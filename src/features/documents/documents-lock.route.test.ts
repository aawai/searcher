import { test } from "vitest";
import { assert, assertEquals, assertMatch } from "@std/assert";
import { eq } from "drizzle-orm";
import * as fflate from "fflate";
import {
    documentAssets,
    documentLinks,
    documents,
    documentTags,
    documentVersions,
} from "../../db/schema.ts";
import {
    createTestApp,
    expectOk,
    insertTestUser,
    TEST_ORIGIN,
} from "../../testing/helpers.ts";
import { executeToolCall } from "../ai/tools.ts";
import { HomeService } from "../home/service.ts";
import { PortabilityService } from "../portability/service.ts";
import { DocumentAssetStore } from "./asset-store.ts";
import {
    getDocumentPosition,
    type DocumentMoveResult,
} from "../../shared/documents.ts";
import { DocumentLockGrantStore } from "./lock-grants.ts";
import { seedUsers } from "./test-helpers.ts";
import type {
    DocumentAssetDto,
    DocumentBacklinksDto,
    DocumentDto,
    DocumentLockStatusDto,
    DocumentPageDto,
    DocumentVersionDto,
} from "../../shared/documents.ts";

const TEST_ENCRYPTION_KEY = "test-documents-lock-route-key-32b";

async function expectFail(
    res: Response,
    expectedStatus: number,
): Promise<{ code: number; message: string; data?: unknown; status: false }> {
    assertEquals(res.status, expectedStatus, await res.clone().text());
    const body = (await res.json()) as {
        code: number;
        message: string;
        data?: unknown;
        status: false;
    };
    assertEquals(body.status, false);
    return body;
}

const ONE_PIXEL_PNG = Uint8Array.from(
    atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    ),
    (ch) => ch.charCodeAt(0),
);

function withScopedEncryptionKey<T>(fn: () => Promise<T>): Promise<T> {
    const prev = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    return fn().finally(() => {
        if (prev === undefined) delete process.env.ENCRYPTION_KEY;
        else process.env.ENCRYPTION_KEY = prev;
    });
}

async function setupAuthedTest() {
    const base = await createTestApp();
    const now = () => Date.now();
    const lockGrants = new DocumentLockGrantStore(now);
    const assetStore = new DocumentAssetStore(":memory:");
    const app = await createTestApp({
        store: base.store,
        auth: base.auth,
        now,
        documentAssets: assetStore,
        documentLockGrants: lockGrants,
    });
    const passwordHash = await app.auth.hashPassword("AccountPass123!");
    await insertTestUser(app.store, {
        id: "u1",
        username: "u1",
        displayName: "User One",
        passwordHash,
        createdAt: 1000,
        updatedAt: 1000,
    });
    await seedUsers(app.store, ["u2"]);
    const session = await app.auth.createSession("u1", 1, {});
    const cookie = app.auth.buildSessionCookieHeader(
        session.token,
        session.maxAgeSeconds,
    ).split(";")[0];

    const call = (
        path: string,
        init: RequestInit = {},
        overrideCookie = cookie,
    ) => {
        const headers = new Headers(init.headers);
        headers.set("Cookie", overrideCookie);
        if (init.method && init.method !== "GET" && init.method !== "HEAD") {
            headers.set("Origin", TEST_ORIGIN);
        }
        if (typeof init.body === "string" && !headers.has("Content-Type")) {
            headers.set("Content-Type", "application/json");
        }
        return app.app.request(`${TEST_ORIGIN}${path}`, { ...init, headers });
    };

    const jsonReq = (method: string, body: unknown): RequestInit => ({
        method,
        body: JSON.stringify(body),
    });

    return { app, assetStore, lockGrants, session, cookie, call, jsonReq };
}

test("Documents Lock HTTP: stale create and append receipts do not bypass relocking", async () => {
    await withScopedEncryptionKey(async () => {
        const { call, jsonReq } = await setupAuthedTest();
        const post = <T>(path: string, input: unknown) =>
            call(path, jsonReq("POST", input)).then(expectOk<T>);
        const input = { requestId: crypto.randomUUID(), body: "私人事项" };
        const doc = await post<DocumentDto>("/api/documents", input);
        const path = "/api/documents/" + doc.id;
        const edit = {
            requestId: crypto.randomUUID(),
            version: doc.version,
            body: "私人事项和追加",
        };
        const saved = await expectOk<DocumentDto>(
            await call(path, jsonReq("PATCH", edit)),
        );
        await post("/api/documents/lock/setup", {
            password: "doc-lock-password",
            autoLockPolicy: "idle_10m",
        });
        await post(path + "/lock", { version: saved.version });
        await post("/api/documents/lock/relock", {});
        await expectFail(
            await call("/api/document-operations/create/" + input.requestId),
            423,
        );
        await expectFail(
            await call("/api/document-operations/update/" + edit.requestId),
            423,
        );
        await expectFail(
            await call("/api/documents", jsonReq("POST", input)),
            423,
        );
        await expectFail(await call(path, jsonReq("PATCH", edit)), 423);
    });
});

test("Documents Lock HTTP: position checks grants again after preview and skips protected items", async () => {
    await withScopedEncryptionKey(async () => {
        const { call, jsonReq } = await setupAuthedTest();
        const post = async <T>(path: string, data: unknown) =>
            expectOk<T>(await call(path, jsonReq("POST", data)));
        const doc = await post<DocumentDto>("/api/documents", {
            title: "私密",
            body: "不得进入位置预览",
        });
        const ordinary = await post<DocumentDto>("/api/documents", {
            title: "普通",
        });
        const inbox = await post<DocumentDto>(
            "/api/documents/inbox/ensure",
            {},
        );
        await post("/api/documents/lock/setup", {
            password: "doc-lock-password",
            autoLockPolicy: "idle_10m",
        });
        const secret = await post<DocumentDto>(
            `/api/documents/${doc.id}/lock`,
            { version: doc.version },
        );
        const items = [inbox, ordinary, secret].map((row) => ({
            id: row.id,
            source: getDocumentPosition(row, []),
        }));
        const target = { notebookId: null, targetPath: [] };
        await post("/api/documents/lock/relock", {});
        await expectFail(
            await call(
                `/api/documents/${doc.id}/position`,
                jsonReq("POST", {
                    source: items[2].source,
                    ...target,
                }),
            ),
            423,
        );
        const results = await post<DocumentMoveResult[]>(
            "/api/document-positions",
            { items, ...target },
        );
        assertEquals(
            results.map((r) => r.status),
            ["skipped", "moved", "skipped"],
        );
        const [read] = await post<DocumentDto[]>(
            "/api/document-positions/preview",
            { ids: [doc.id] },
        );
        assertEquals(read.positionRevision, secret.positionRevision);
        assertEquals(read.locked, true);
        assertEquals(read.snippet, "");
        assertEquals("body" in read, false);
    });
});

test("Documents Lock HTTP: end-to-end encryption, gating, anti-double-encrypt, FTS/AI/export isolation, and permanent unlock", async () => {
    await withScopedEncryptionKey(async () => {
        const { app, assetStore, call, jsonReq } = await setupAuthedTest();

        // 1. Create a rich document with title, body, task, snippet, tag, link, and home pin.
        const created = await expectOk<DocumentDto>(
            await call(
                "/api/documents",
                jsonReq("POST", {
                    title: "私密财务账本",
                    body:
                        "机密口令SECRET999\n\n- [ ] 待办事项\n\n```sh\necho secret\n```\n\n#finance [[关联文档]]",
                    isHomeFixed: true,
                }),
            ),
        );

        // Upload an image asset and reference it inside the document body.
        const form = new FormData();
        form.append(
            "file",
            new File([ONE_PIXEL_PNG], "receipt.png", { type: "image/png" }),
        );
        form.append("kind", "image");
        const uploaded = await expectOk<DocumentAssetDto>(
            await call(`/api/documents/${created.id}/assets`, {
                method: "POST",
                body: form,
            }),
        );
        const bodyWithImage =
            `${created.body}\n\n![票据](asset://${uploaded.assetId})`;
        const withImage = await expectOk<DocumentDto>(
            await call(
                `/api/documents/${created.id}`,
                jsonReq("PATCH", {
                    version: created.version,
                    body: bodyWithImage,
                    origin: "manual",
                }),
            ),
        );

        // 2. Setup lock password & lock the document.
        const setupStatus = await expectOk<DocumentLockStatusDto>(
            await call(
                "/api/documents/lock/setup",
                jsonReq("POST", {
                    password: "doc-lock-password",
                    autoLockPolicy: "idle_10m",
                }),
            ),
        );
        assertEquals(setupStatus.hasPassword, true);
        assertEquals(setupStatus.unlocked, true);

        const lockedDoc = await expectOk<DocumentDto>(
            await call(
                `/api/documents/${created.id}/lock`,
                jsonReq("POST", { version: withImage.version }),
            ),
        );
        assertEquals(lockedDoc.isLocked, true);
        assertEquals(lockedDoc.locked, false);
        assertEquals(lockedDoc.isHomeFixed, false);
        assertEquals(lockedDoc.snippet, "");
        assertEquals(lockedDoc.openTaskCount, 0);
        assertEquals(lockedDoc.totalTaskCount, 0);
        assertEquals(lockedDoc.primaryCommand, null);
        assertEquals(lockedDoc.body, bodyWithImage);

        // 3. Inspect raw SQLite columns: body and version bodies must be AES-GCM ciphertext.
        await app.store.read(async (db) => {
            const [rawDoc] = await db
                .select()
                .from(documents)
                .where(eq(documents.id, created.id))
                .limit(1)
                .all();
            assert(rawDoc.isLocked);
            assertEquals(rawDoc.isHomeFixed, false);
            assertEquals(rawDoc.snippet, "");
            assertEquals(rawDoc.openTaskCount, 0);
            assertEquals(rawDoc.totalTaskCount, 0);
            assertEquals(rawDoc.primaryCommand, null);
            assertMatch(rawDoc.currentBody, /^v1:[0-9a-f]+:[0-9a-f]+$/);
            assert(!rawDoc.currentBody.includes("SECRET999"));

            const rawVersions = await db
                .select()
                .from(documentVersions)
                .where(eq(documentVersions.documentId, created.id))
                .all();
            assert(rawVersions.length >= 1);
            for (const v of rawVersions) {
                assertMatch(v.body, /^v1:[0-9a-f]+:[0-9a-f]+$/);
            }
            const tags = await db
                .select()
                .from(documentTags)
                .where(eq(documentTags.documentId, created.id))
                .all();
            const links = await db
                .select()
                .from(documentLinks)
                .where(eq(documentLinks.sourceDocumentId, created.id))
                .all();
            assertEquals(tags.length, 0);
            assertEquals(links.length, 0);
        });

        // 4. Updating title/favorite without body MUST NOT double-encrypt.
        const titleUpdated = await expectOk<DocumentDto>(
            await call(
                `/api/documents/${created.id}`,
                jsonReq("PATCH", {
                    version: lockedDoc.version,
                    title: "私密财务账本-2026",
                    isFavorite: true,
                }),
            ),
        );
        assertEquals(titleUpdated.body, bodyWithImage);
        assertEquals(titleUpdated.isFavorite, true);

        // 5. Conflict 409 when unlocked returns decrypted body, never ciphertext.
        const conflictRes = await call(
            `/api/documents/${created.id}`,
            jsonReq("PATCH", {
                version: 1,
                title: "stale",
            }),
        );
        const conflict = await expectFail(conflictRes, 409);
        const conflictDoc = (conflict.data as { currentDocument: DocumentDto })
            .currentDocument;
        assertEquals(conflictDoc.body, bodyWithImage);
        assert(!conflictDoc.body.startsWith("v1:"));

        // 6. Unlocked asset list detects reference inside encrypted body & blocks delete; download uses no-store.
        const assetsWhileUnlocked = await expectOk<{
            items: DocumentAssetDto[];
        }>(await call(`/api/documents/${created.id}/assets`));
        assertEquals(assetsWhileUnlocked.items[0].referencedInBody, true);
        await expectFail(
            await call(
                `/api/documents/${created.id}/assets/${uploaded.assetId}`,
                { method: "DELETE" },
            ),
            400,
        );
        const assetDownload = await call(
            `/api/documents/${created.id}/assets/${uploaded.assetId}`,
            { headers: { "If-None-Match": `"${uploaded.sha256}"` } },
        );
        assertEquals(assetDownload.status, 200);
        assertEquals(assetDownload.headers.get("Cache-Control"), "no-store");
        assertEquals(assetDownload.headers.get("ETag"), null);

        // 7. AI tools always exclude locked documents even while session is unlocked.
        const aiLookup = await executeToolCall(
            "lookup_documents",
            { query: "私密财务账本" },
            {
                store: app.store,
                userId: "u1",
                allowedTools: { documents: true, apps: false, webSearch: false },
            },
        );
        assertEquals((aiLookup.result as unknown[]).length, 0);
        const aiRead = await executeToolCall(
            "read_document",
            { documentId: created.id },
            {
                store: app.store,
                userId: "u1",
                allowedTools: { documents: true, apps: false, webSearch: false },
            },
        );
        assert(Boolean(aiRead.error));

        // 8. Export ZIP excludes locked documents.
        const portability = new PortabilityService(
            app.store,
            () => Date.now(),
            assetStore,
        );
        const exportedZip = await portability.exportUserDataZip("u1");
        const unzipped = fflate.unzipSync(exportedZip);
        const noteEntries = Object.keys(unzipped).filter((k) =>
            k.startsWith("notes/")
        );
        assertEquals(noteEntries.length, 0);

        // 9. Relock session -> enforce 200 redacted GET & 423 on all sensitive endpoints.
        const relocked = await expectOk<DocumentLockStatusDto>(
            await call("/api/documents/lock/relock", { method: "POST" }),
        );
        assertEquals(relocked.unlocked, false);

        const redacted = await expectOk<DocumentDto>(
            await call(`/api/documents/${created.id}`),
        );
        assertEquals(redacted.isLocked, true);
        assertEquals(redacted.locked, true);
        assertEquals(redacted.body, "");
        assertEquals(redacted.snippet, "");
        assertEquals(redacted.displayTitle, "私密财务账本-2026");

        // includeBody=true list must never return locked body.
        const listWithBody = await expectOk<{ items: DocumentDto[] }>(
            await call("/api/documents?includeBody=true"),
        );
        const listedItem = listWithBody.items.find((d) => d.id === created.id);
        assertEquals(listedItem?.isLocked, true);
        assertEquals(listedItem?.locked, true);
        assertEquals(listedItem?.body, "");

        // HomeService.getContinue must return visible title without reading body.
        const homeContinue = await new HomeService(app.store).getContinue("u1");
        assertEquals(homeContinue.document?.displayTitle, "私密财务账本-2026");

        // Search finds visible title, never matches plaintext or ciphertext ("v1" / "SECRET999").
        const searchTitle = await expectOk<DocumentPageDto>(
            await call("/api/documents/search?q=财务账本"),
        );
        assertEquals(searchTitle.items.map((d) => d.id), [created.id]);
        assertEquals(searchTitle.items[0].match?.title, true);
        assertEquals(searchTitle.items[0].match?.bodyTerms, []);
        assertEquals(searchTitle.items[0].match?.excerpts, []);
        const searchSecret = await expectOk<DocumentPageDto>(
            await call("/api/documents/search?q=SECRET999"),
        );
        assertEquals(searchSecret.items.length, 0);
        const searchCipherPrefix = await expectOk<DocumentPageDto>(
            await call("/api/documents/search?q=v1"),
        );
        assertEquals(searchCipherPrefix.items.length, 0);

        // Hard 423 gating across mutating/read endpoints (including stale version!).
        await expectFail(
            await call(
                `/api/documents/${created.id}`,
                jsonReq("PATCH", { version: 1, title: "hacked" }),
            ),
            423,
        );
        await expectFail(
            await call(`/api/documents/${created.id}?version=${redacted.version}`, {
                method: "DELETE",
            }),
            423,
        );
        await expectFail(
            await call(`/api/documents/${created.id}/permanent`, {
                method: "DELETE",
            }),
            423,
        );
        await expectFail(
            await call(`/api/documents/${created.id}/versions`),
            423,
        );
        await expectFail(
            await call(
                `/api/documents/${created.id}/versions/1/restore`,
                jsonReq("POST", {
                    version: redacted.version,
                    fingerprint: "0".repeat(64),
                }),
            ),
            423,
        );
        await expectFail(
            await call(`/api/documents/${created.id}/assets`),
            423,
        );
        await expectFail(
            await call(
                `/api/documents/${created.id}/assets/${uploaded.assetId}`,
            ),
            423,
        );
        await expectFail(
            await call(
                `/api/documents/${created.id}/assets/${uploaded.assetId}`,
                { method: "DELETE" },
            ),
            423,
        );
        await expectFail(
            await call(`/api/documents/${created.id}/backlinks`),
            423,
        );
        await expectFail(
            await call(
                "/api/documents/tasks/quick-add",
                jsonReq("POST", {
                    text: "bypass task",
                    targetDocumentId: created.id,
                }),
            ),
            423,
        );

        // Ensure another user still gets 404 (not 423) to avoid leaking existence.
        const u2Session = await app.auth.createSession("u2", 1, {});
        const u2Cookie = app.auth.buildSessionCookieHeader(
            u2Session.token,
            u2Session.maxAgeSeconds,
        ).split(";")[0];
        await expectFail(
            await call(`/api/documents/${created.id}`, {}, u2Cookie),
            404,
        );
        await expectFail(
            await call(`/api/documents/${created.id}/versions`, {}, u2Cookie),
            404,
        );

        // 10. Unlock -> verify decrypted versions & permanent unlock restores plaintext + FTS.
        await expectOk<DocumentLockStatusDto>(
            await call(
                "/api/documents/lock/unlock",
                jsonReq("POST", { password: "doc-lock-password" }),
            ),
        );
        const versions = await expectOk<DocumentVersionDto[]>(
            await call(`/api/documents/${created.id}/versions`),
        );
        assert(versions.every((v) => !("body" in v) && !("title" in v)));
        const detail = await expectOk<{ body: string }>(
            await call(`/api/documents/${created.id}/versions/1`),
        );
        assertEquals(detail.body, created.body);

        const unlockedPermanent = await expectOk<DocumentDto>(
            await call(
                `/api/documents/${created.id}/lock`,
                { method: "DELETE" },
            ),
        );
        assertEquals(unlockedPermanent.isLocked, false);
        assertEquals(unlockedPermanent.locked, false);
        assertEquals(unlockedPermanent.body, bodyWithImage);

        const searchAfterUnlock = await expectOk<DocumentPageDto>(
            await call("/api/documents/search?q=SECRET999"),
        );
        assertEquals(searchAfterUnlock.items.map((d) => d.id), [created.id]);

        // Ensure assets still exist after unlock.
        const dbAssets = await app.store.read((db) =>
            db
                .select()
                .from(documentAssets)
                .where(eq(documentAssets.documentId, created.id))
                .all()
        );
        assertEquals(dbAssets.length, 1);
    });
});

test("Documents Lock HTTP: on_leave scoping, logout revocation, and 429 rate limiting", async () => {
    await withScopedEncryptionKey(async () => {
        const { app, lockGrants, session, call, jsonReq } =
            await setupAuthedTest();

        await expectOk<DocumentLockStatusDto>(
            await call(
                "/api/documents/lock/setup",
                jsonReq("POST", {
                    password: "doc-lock-password",
                    autoLockPolicy: "on_leave",
                    unlockSession: false,
                }),
            ),
        );
        const docA = await expectOk<DocumentDto>(
            await call("/api/documents", jsonReq("POST", { title: "A", body: "bodyA" })),
        );
        const docB = await expectOk<DocumentDto>(
            await call("/api/documents", jsonReq("POST", { title: "B", body: "bodyB" })),
        );
        await expectOk<DocumentDto>(
            await call(
                `/api/documents/${docA.id}/lock`,
                jsonReq("POST", { password: "doc-lock-password" }),
            ),
        );
        // Relock and lock B with password.
        await call("/api/documents/lock/relock", { method: "POST" });
        await expectOk<DocumentDto>(
            await call(
                `/api/documents/${docB.id}/lock`,
                jsonReq("POST", { password: "doc-lock-password" }),
            ),
        );

        // Unlock only docB -> docA must remain locked.
        await expectOk<DocumentLockStatusDto>(
            await call(
                "/api/documents/lock/unlock",
                jsonReq("POST", {
                    password: "doc-lock-password",
                    documentId: docB.id,
                }),
            ),
        );
        const readB = await expectOk<DocumentDto>(
            await call(`/api/documents/${docB.id}`),
        );
        const readA = await expectOk<DocumentDto>(
            await call(`/api/documents/${docA.id}`),
        );
        assertEquals(readB.locked, false);
        assertEquals(readB.body, "bodyB");
        assertEquals(readA.locked, true);
        assertEquals(readA.body, "");

        // Verify backlinks returns 423 on locked docA, 200 on unlocked docB.
        await expectFail(await call(`/api/documents/${docA.id}/backlinks`), 423);
        await expectOk<DocumentBacklinksDto>(
            await call(`/api/documents/${docB.id}/backlinks`),
        );

        // Test 5 wrong password failures trigger 429 with Retry-After on the next attempt.
        for (let i = 0; i < 5; i++) {
            await expectFail(
                await call(
                    "/api/documents/lock/unlock",
                    jsonReq("POST", { password: "wrong-password" }),
                ),
                403,
            );
        }
        const limited = await call(
            "/api/documents/lock/unlock",
            jsonReq("POST", { password: "wrong-password" }),
        );
        assertEquals(limited.status, 429);
        assert(limited.headers.get("Retry-After") !== null);

        // Logout clears grant.
        assertEquals(lockGrants.getStatus("u1", session.token).unlocked, true);
        await app.auth.createSession("u1", 1, {});
        await call("/api/auth/logout", { method: "POST" });
        assertEquals(lockGrants.getStatus("u1", session.token).unlocked, false);
    });
});

test("Documents Lock HTTP: change/reset password, trash/version restore, and lock target pre-validation", async () => {
    await withScopedEncryptionKey(async () => {
        const { app, lockGrants, session, call, jsonReq } =
            await setupAuthedTest();

        await expectOk<DocumentLockStatusDto>(
            await call(
                "/api/documents/lock/setup",
                jsonReq("POST", {
                    password: "doc-lock-password",
                    unlockSession: false,
                }),
            ),
        );

        // Pre-validation: locking missing doc (404) or inbox (400) must NOT unlock session.
        const inbox = await expectOk<DocumentDto>(
            await call("/api/documents/inbox/ensure", { method: "POST" }),
        );
        await expectFail(
            await call(
                "/api/documents/nonexistent-id/lock",
                jsonReq("POST", { password: "doc-lock-password" }),
            ),
            404,
        );
        assertEquals(lockGrants.getStatus("u1", session.token).unlocked, false);
        await expectFail(
            await call(
                `/api/documents/${inbox.id}/lock`,
                jsonReq("POST", { password: "doc-lock-password" }),
            ),
            400,
        );
        assertEquals(lockGrants.getStatus("u1", session.token).unlocked, false);

        // Create doc with 2 versions, lock it, restore version while unlocked.
        const doc = await expectOk<DocumentDto>(
            await call(
                "/api/documents",
                jsonReq("POST", {
                    title: "Versioned Secret",
                    body: "version-one-secret",
                }),
            ),
        );
        const docV2 = await expectOk<DocumentDto>(
            await call(
                `/api/documents/${doc.id}`,
                jsonReq("PATCH", {
                    version: doc.version,
                    body: "version-two-secret",
                    origin: "manual",
                }),
            ),
        );
        const locked = await expectOk<DocumentDto>(
            await call(
                `/api/documents/${doc.id}/lock`,
                jsonReq("POST", { password: "doc-lock-password" }),
            ),
        );
        assertEquals(locked.body, docV2.body);
        await expectFail(
            await call(
                `/api/documents/${doc.id}/versions/${locked.version}/writing`,
            ),
            423,
        );
        const revision = async () => await expectOk(await call(`/api/documents/${doc.id}/revision`));
        const expectedRevision = { id: doc.id, version: locked.version, positionRevision: locked.positionRevision };
        assertEquals(await revision(), expectedRevision);
        const basisPath = `/api/documents/${doc.id}/versions/${locked.version}/editing`;
        const editing = await expectOk<{ fingerprint: string }>(
            await call(basisPath),
        );

        const firstPreview = await expectOk<{ fingerprint: string }>(
            await call(
                `/api/documents/${doc.id}/versions/1/preview`,
                jsonReq("POST", { version: locked.version }),
            ),
        );
        const staleRestore = () =>
            call(
                `/api/documents/${doc.id}/versions/1/restore`,
                jsonReq("POST", {
                    version: locked.version,
                    fingerprint: firstPreview.fingerprint,
                }),
            );
        lockGrants.revokeSession(session.token);
        assertEquals(await revision(), expectedRevision);
        await expectFail(await staleRestore(), 423);
        await expectFail(await call(basisPath), 423);
        await expectFail(
            await call(`/api/documents/${doc.id}/versions/1`),
            423,
        );
        lockGrants.grant("u1", session.token, "idle_5m");
        await expectFail(await staleRestore(), 400);
        await expectFail(
            await call(
                `/api/documents/${doc.id}`,
                jsonReq("PATCH", {
                    version: locked.version,
                    body: "expired editing grant",
                    reviewFingerprint: editing.fingerprint,
                }),
            ),
            409,
        );
        const preview = await expectOk<{ fingerprint: string }>(
            await call(
                `/api/documents/${doc.id}/versions/1/preview`,
                jsonReq("POST", { version: locked.version }),
            ),
        );
        const restoredV1 = await expectOk<DocumentDto>(
            await call(
                `/api/documents/${doc.id}/versions/1/restore`,
                jsonReq("POST", {
                    version: locked.version,
                    fingerprint: preview.fingerprint,
                }),
            ),
        );
        assertEquals(restoredV1.isLocked, true);
        assertEquals(restoredV1.body, "version-one-secret");
        assertEquals(restoredV1.snippet, "");

        await app.store.read(async (db) => {
            const [raw] = await db
                .select()
                .from(documents)
                .where(eq(documents.id, doc.id))
                .limit(1)
                .all();
            assertMatch(raw.currentBody, /^v1:[0-9a-f]+:[0-9a-f]+$/);
            assertEquals(raw.snippet, "");
        });

        // Soft delete -> relock -> restore from trash keeps redacted state & encrypted snippet.
        const deleteRes = await call(
            `/api/documents/${doc.id}?version=${restoredV1.version}`,
            { method: "DELETE" },
        );
        assertEquals(deleteRes.status, 200);
        await expectOk(
            await call("/api/documents/lock/relock", { method: "POST" }),
        );
        const restoredFromTrash = await expectOk<DocumentDto>(
            await call(`/api/documents/${doc.id}/restore`, { method: "POST" }),
        );
        assertEquals(restoredFromTrash.isLocked, true);
        assertEquals(restoredFromTrash.locked, true);
        assertEquals(restoredFromTrash.body, "");
        assertEquals(restoredFromTrash.snippet, "");

        // HTTP change password revokes unlock grants.
        await expectOk(
            await call(
                "/api/documents/lock/unlock",
                jsonReq("POST", { password: "doc-lock-password" }),
            ),
        );
        const changed = await expectOk<DocumentLockStatusDto>(
            await call(
                "/api/documents/lock/password",
                jsonReq("PUT", {
                    currentPassword: "doc-lock-password",
                    newPassword: "new-lock-password",
                }),
            ),
        );
        assertEquals(changed.unlocked, false);
        await expectFail(
            await call(
                "/api/documents/lock/unlock",
                jsonReq("POST", { password: "doc-lock-password" }),
            ),
            403,
        );

        // HTTP reset password with account password works and keeps session locked.
        const reset = await expectOk<DocumentLockStatusDto>(
            await call(
                "/api/documents/lock/password",
                jsonReq("PUT", {
                    accountPassword: "AccountPass123!",
                    newPassword: "reset-lock-password",
                }),
            ),
        );
        assertEquals(reset.unlocked, false);

        const adminId = await insertTestUser(app.store, {
            username: "lock-auditor",
            role: "admin",
        });
        const { token } = await app.auth.createSession(adminId, 1);
        for (const action of [
            "document.lock.setup",
            "document.lock.password_change",
            "document.lock.password_reset",
        ]) {
            const { items } = await app.ok<{
                items: { targetType: string; targetId: string; action: string }[];
            }>(`/api/admin/audit-logs?category=user&action=${action}`, { token });
            assertEquals(items.map((i) => [i.targetType, i.targetId, i.action]), [
                ["user_document_lock", "u1", action],
            ]);
        }
        const unlockedAfterReset = await expectOk<DocumentLockStatusDto>(
            await call(
                "/api/documents/lock/unlock",
                jsonReq("POST", { password: "reset-lock-password" }),
            ),
        );
        assertEquals(unlockedAfterReset.unlocked, true);
    });
});
