import { test, vi } from "vitest";
import { assertEquals, assertObjectMatch, assertRejects } from "@std/assert";
import {
    DOCUMENT_MAX_ASSETS_PER_DOC,
    DOCUMENT_SNAPSHOT_RETENTION,
} from "../../shared/documents.ts";
import { DocumentAssetStore } from "./asset-store.ts";
import { DocumentAssetsService } from "./assets.ts";
import {
    DocumentLockedError,
    DocumentNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { DocumentLockGrantStore } from "./lock-grants.ts";
import { DocumentsService } from "./service.ts";
import { openDocsService } from "./test-helpers.ts";

const user = "user-1";
const file = {
    originalName: "task.txt",
    mimeType: "text/plain",
    bytes: new TextEncoder().encode("task"),
};

test.each(["previewRestore", "previewCleanup"] as const)(
    "%s rejects stale private conflicts across re-unlock",
    async (method) => {
        await using ctx = await openDocsService();
        const lockGrants = new DocumentLockGrantStore();
        const docs = new DocumentsService(ctx.store, Date.now, undefined, {
            lockGrants,
            encryptionKey: "test-documents-lock-route-key-32b",
        });
        const { id } = await docs.create(user, { body: "private" });
        const grant = () => lockGrants.grant(user, "token", "on_leave", id);
        grant();
        await docs.lockDocument(user, id, { version: 1 }, "token");
        grant();
        const epoch = lockGrants.sessionEpoch("token");
        vi.spyOn(lockGrants, "sessionEpoch").mockImplementationOnce(() => {
            queueMicrotask(() => {
                lockGrants.revokeSession("token");
                grant();
            });
            return epoch;
        });
        await assertRejects(
            () => docs[method](user, id, 1, 999, "token"),
            DocumentLockedError,
        );
    },
);

test("quick add observes attachment slots; clearing completed tasks relinquishes current ownership", async () => {
    await using ctx = await openDocsService();
    const storage = new DocumentAssetStore(":memory:");
    const docs = new DocumentsService(ctx.store, Date.now, storage);
    const assets = new DocumentAssetsService(ctx.store, Date.now, storage);
    const { id, version } = await docs.ensureInbox(user);
    const { assetId } = await assets.upload(user, id, file);
    const text = `[task](asset://${assetId})`;
    const saved = await docs.update(user, id, {
        version,
        body: text,
        origin: "manual",
    });
    const removed = await docs.update(user, id, {
        version: saved.version,
        body: "",
        origin: "manual",
    });
    await assets.delete(user, id, assetId);
    for (let i = 0; i < DOCUMENT_MAX_ASSETS_PER_DOC; i++)
        await assets.upload(user, id, file);
    await assertRejects(
        () => docs.quickAddTask(user, { text }),
        DocumentValidationError,
    );
    assertEquals((await docs.get(user, id)).version, removed.version);
    const [first] = await assets.list(user, id);
    await assets.delete(user, id, first.assetId);
    const { document } = await docs.quickAddTask(user, { text });
    const listed = async () =>
        (await assets.list(user, id)).some((row) => row.assetId === assetId);
    assertEquals(await listed(), true);
    const plan = await docs.previewCleanup(
        user,
        id,
        saved.version,
        document.version,
    );
    await docs.cleanupVersion(
        user,
        id,
        saved.version,
        document.version,
        plan.fingerprint,
    );
    assertEquals((await assets.read(user, id, assetId)).bytes, file.bytes);
    const done = await docs.update(user, id, {
        version: document.version,
        body: `- [x] ${text}`,
    });
    await docs.clearCompletedInboxTasks(user, done.version);
    assertEquals(await listed(), false);
    await assertRejects(
        () => assets.read(user, id, assetId),
        DocumentNotFoundError,
    );
});

test("rapid AI and mixed autosaves remain identifiable after manual edits and obey snapshot retention", async () => {
    await using ctx = await openDocsService();
    const docs = ctx.service;
    const { id } = await docs.create(user, { body: "start" });
    for (
        let version = 1;
        version <= DOCUMENT_SNAPSHOT_RETENTION + 1;
        version++
    ) {
        await docs.update(user, id, {
            version,
            body: `edit ${version}`,
            source: version % 2 ? "ai" : "mixed",
        });
    }
    const version = DOCUMENT_SNAPSHOT_RETENTION + 2;
    await docs.update(user, id, { version, body: "manual" });
    await assertRejects(
        () => docs.versionDetail(user, id, 2),
        DocumentNotFoundError,
    );
    assertObjectMatch(await docs.versionDetail(user, id, 3), {
        source: "mixed",
        reason: "snapshot",
        body: "edit 2",
    });
    assertObjectMatch(await docs.versionDetail(user, id, version), {
        source: "ai",
        body: `edit ${version - 1}`,
    });
    await assertRejects(
        () => docs.versionDetail(user, id, version + 1),
        DocumentNotFoundError,
    );
});
