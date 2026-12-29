import type { DatabaseStore } from "../../db/database.ts";
import { test } from "vitest";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, assertEquals, assertRejects } from "@std/assert";
import { eq, sql } from "drizzle-orm";
import {
    documentAssetReclaims,
    documentAssets,
    documents,
} from "../../db/schema.ts";
import {
    DOCUMENT_ATTACHMENT_MAX_BYTES,
    DOCUMENT_USER_ASSETS_QUOTA_BYTES,
} from "../../shared/documents.ts";
import {
    PNG_HEADER,
    withTempDir,
    withTestStore,
} from "../../testing/helpers.ts";
import { DocumentAssetStore, sweepDocumentAssetFiles } from "./asset-store.ts";
import {
    DocumentAssetsService,
    expirePasteAssets,
    retryDocumentAssetCollection,
} from "./assets.ts";
import {
    DocumentLockedError,
    DocumentNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { DocumentLockGrantStore } from "./lock-grants.ts";
import { documentAssetReferences } from "./markdown.ts";
import { DocumentsService } from "./service.ts";
import { openDocsStore, seedUsers } from "./test-helpers.ts";

const owner = "owner";
const file = {
    originalName: "data.txt",
    mimeType: "text/plain",
    bytes: new TextEncoder().encode("附件字节"),
};
const png = { originalName: "a.png", mimeType: "image/png", bytes: PNG_HEADER };

async function setup(storage = new DocumentAssetStore(":memory:")) {
    const ctx = await openDocsStore();
    await seedUsers(ctx.store, [owner, "other"]);
    const lockGrants = new DocumentLockGrantStore();
    const options = {
        encryptionKey: "test-documents-lock-route-key-32b",
        lockGrants,
    };
    const docs = new DocumentsService(ctx.store, Date.now, storage, options);
    const assets = new DocumentAssetsService(
        ctx.store,
        Date.now,
        storage,
        options,
    );
    const { id } = await docs.create(owner, { body: "first" });
    return { ...ctx, assets, docs, id, storage, lockGrants };
}

test("ordinary files accept exactly 25 MiB and reject one extra byte without publishing another asset", async () => {
    await using ctx = await setup();
    const bytes = new Uint8Array(DOCUMENT_ATTACHMENT_MAX_BYTES + 1).fill(0x61);
    const saved = await ctx.assets.upload(owner, ctx.id, {
        ...file,
        bytes: bytes.subarray(0, DOCUMENT_ATTACHMENT_MAX_BYTES),
    });
    assertEquals(saved.byteSize, DOCUMENT_ATTACHMENT_MAX_BYTES);
    await assertRejects(
        () => ctx.assets.upload(owner, ctx.id, { ...file, bytes }),
        DocumentValidationError,
    );
    assertEquals((await ctx.assets.list(owner, ctx.id)).map((item) => item.assetId), [saved.assetId]);
    assertEquals((await ctx.storage.listFiles()).length, 1);
});

test("B04: a detached file survives shared history, quota recheck and restoration", async () => {
    await using ctx = await setup();
    const { id, assets, docs } = ctx;
    const { assetId } = await assets.upload(owner, id, file);
    const body = `[a](asset://${assetId}) [b](asset://${assetId})`;
    await docs.update(owner, id, { version: 1, body, origin: "manual" });
    await docs.update(owner, id, {
        version: 2,
        body: `${body}!`,
        origin: "manual",
    });
    await docs.update(owner, id, {
        version: 3,
        body: "removed",
        origin: "manual",
    });
    assertEquals(await assets.delete(owner, id, assetId), { retained: true });
    assertEquals(await assets.list(owner, id), []);
    const plan = await docs.previewCleanup(owner, id, 2, 4);
    assertEquals(plan.historyBytes, file.bytes.length);
    assertEquals(plan.releaseBytes, 0);
    await docs.cleanupVersion(owner, id, 2, 4, plan.fingerprint);
    const last = await docs.previewCleanup(owner, id, 3, 4);
    assertEquals(
        last.files.map((r) => r.assetId),
        [assetId],
    );
    assertEquals(last.releaseBytes, file.bytes.length);
    const preview = await docs.previewRestore(owner, id, 3, 4);
    assertEquals(preview.missing, []);
    for (let i = 0; i < 49; i++) await assets.upload(owner, id, file);
    const finalSlots = await Promise.allSettled([
        assets.upload(owner, id, file),
        assets.upload(owner, id, file),
    ]);
    assertEquals(finalSlots.filter((r) => r.status === "fulfilled").length, 1);
    const full = await docs.previewRestore(owner, id, 3, 4);
    assert(full.overLimit);
    await assertRejects(() =>
        docs.restoreVersion(owner, id, 3, 4, full.fingerprint),
    );
    const [first] = await assets.list(owner, id);
    await assets.delete(owner, id, first.assetId);
    await assertRejects(() =>
        docs.restoreVersion(owner, id, 3, 4, preview.fingerprint),
    );
    const ready = await docs.previewRestore(owner, id, 3, 4);
    const restored = await docs.restoreVersion(
        owner,
        id,
        3,
        4,
        ready.fingerprint,
    );
    assertEquals(restored.body, `${body}!`);
    assertEquals((await assets.list(owner, id)).length, 50);
    assertEquals((await assets.read(owner, id, assetId)).bytes, file.bytes);
    await docs.update(owner, id, {
        version: restored.version,
        body: "again",
        origin: "manual",
    });
    assertEquals((await assets.list(owner, id)).length, 49);
});

test("B04: a retried conflict copy rewrites only destinations and survives permanent deletion", async () => {
    await using ctx = await setup();
    const { id, assets, docs } = ctx;
    const a = await assets.upload(owner, id, file);
    const b = await assets.upload(owner, id, png);
    await assets.upload(owner, id, { ...file, originalName: "mounted.txt" });
    const literal = `\`[code](asset://${a.assetId})\``;
    const table = `<table><tbody><tr><td><img src="asset://${b.assetId}" alt="test"></td></tr></tbody></table>`;
    const body = `[asset://${a.assetId}](asset://${a.assetId}) [a](asset://${a.assetId})\n\n![图][img]\n\n[img]: asset://${b.assetId}\n\n${table}\n\n${literal}`;
    const input = { body, requestId: crypto.randomUUID(), copyFromId: id };
    await assertRejects(
        () => docs.create("other", input),
        DocumentNotFoundError,
    );
    const dst = await docs.create(owner, input);
    const retry = await docs.create(owner, input);
    assertEquals(retry.id, dst.id);
    assert(dst.body.includes(literal));
    assert(!dst.body.includes(table));
    assert(dst.body.includes(`[asset://${a.assetId}]`));
    const refs = documentAssetReferences(dst.body);
    assertEquals(refs.size, 2);
    assert(!refs.has(a.assetId) && !refs.has(b.assetId));
    await docs.permanentDelete(owner, id);
    const items = await assets.list(owner, dst.id);
    assertEquals(items.length, 3);
    for (const item of items) {
        assertEquals(
            refs.has(item.assetId),
            item.originalName !== "mounted.txt",
        );
        assertEquals(
            (await assets.read(owner, dst.id, item.assetId)).bytes,
            item.kind === "image" ? PNG_HEADER : file.bytes,
        );
        await assertRejects(
            () => assets.read("other", dst.id, item.assetId),
            DocumentNotFoundError,
        );
    }
});

test("B04: file corruption and database abort leave no published copy or leaked staging bytes", async () => {
    await using ctx = await setup();
    const { id, assets, docs, storage, store } = ctx;
    const row = await assets.upload(owner, id, file);
    const input = {
        requestId: crypto.randomUUID(),
        copyFromId: id,
        body: `[link](asset://${row.assetId})`,
    };
    await storage.write(row.assetId, new Uint8Array(file.bytes.length));
    await assertRejects(
        () => docs.create(owner, input),
        DocumentValidationError,
    );
    await storage.write(row.assetId, file.bytes);
    await store.run((db) =>
        db.run(
            sql`CREATE TRIGGER abort_copy BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT, 'abort copy'); END`,
        ),
    );
    await assertRejects(() => docs.create(owner, input));
    assertEquals(await storage.listFiles(), [`${row.assetId}.bin`]);
    assertEquals(
        (await store.read((db) => db.select().from(documents))).map(
            (d) => d.id,
        ),
        [id],
    );
    await storage.write(crypto.randomUUID(), PNG_HEADER);
    await sweepDocumentAssetFiles(store, storage);
    assertEquals(await storage.listFiles(), [`${row.assetId}.bin`]);
    await store.run((db) => db.run(sql`DROP TRIGGER abort_copy`));
    await docs.create(owner, input);
    assertEquals((await storage.listFiles()).length, 2);
});

test("B04: private legacy snapshots retain bytes; revocation blocks reads and copying", async () => {
    await using ctx = await setup();
    const { id, assets, docs, lockGrants } = ctx;
    const row = await assets.upload(owner, id, file);
    await docs.update(owner, id, {
        version: 1,
        body: `[a](asset://${row.assetId})`,
        origin: "manual",
    });
    await docs.update(owner, id, {
        version: 2,
        body: "removed",
        origin: "manual",
    });
    lockGrants.grant(owner, "token", "on_leave", id);
    await docs.lockDocument(owner, id, { version: 3 }, "token");
    lockGrants.grant(owner, "token", "on_leave", id);
    assertEquals(await assets.delete(owner, id, row.assetId, "token"), {
        retained: true,
    });
    await assertRejects(
        () =>
            docs.create(
                owner,
                { copyFromId: id, requestId: crypto.randomUUID() },
                "token",
            ),
        DocumentLockedError,
    );
    lockGrants.revokeSession("token");
    await assertRejects(
        () => assets.read(owner, id, row.assetId, "token"),
        DocumentLockedError,
    );
    await retryDocumentAssetCollection(ctx.store, ctx.storage);
    assertEquals(
        await ctx.storage.readBytes(`fs:${row.assetId}.bin`),
        file.bytes,
    );
});

test("B04: stale cleanup and restore confirmations fail after physical loss; the last confirmed owner releases bytes", async () => {
    await using ctx = await setup();
    const { id, assets, docs, storage } = ctx;
    const a = await assets.upload(owner, id, file);
    const b = await assets.upload(owner, id, png);
    const body = `[one](asset://${a.assetId}) ![two](asset://${b.assetId})`;
    await docs.update(owner, id, { version: 1, body, origin: "manual" });
    await docs.update(owner, id, { version: 2, body: "now", origin: "manual" });
    for (const item of [a, b]) await assets.delete(owner, id, item.assetId);
    const cleanup = await docs.previewCleanup(owner, id, 2, 3);
    const restore = await docs.previewRestore(owner, id, 2, 3);
    assertEquals(cleanup.releaseBytes, file.bytes.length + PNG_HEADER.length);
    for (const name of await storage.listFiles())
        await storage.remove(`fs:${name}`);
    const missing = await docs.previewRestore(owner, id, 2, 3);
    assertEquals(missing.missing.length, 2);
    await assertRejects(
        () => docs.restoreVersion(owner, id, 2, 3, restore.fingerprint),
        DocumentValidationError,
    );
    await assertRejects(
        () => docs.cleanupVersion(owner, id, 2, 3, cleanup.fingerprint),
        DocumentValidationError,
    );
    await storage.write(a.assetId, file.bytes);
    await storage.write(b.assetId, png.bytes);
    await docs.cleanupVersion(owner, id, 2, 3, cleanup.fingerprint);
    assertEquals(await storage.listFiles(), []);
    assertEquals(
        await ctx.store.read((db) => db.select().from(documentAssets)),
        [],
    );
});

test("B04: startup removes interrupted writes but preserves held trash files on disk", async () => {
    await withTempDir("searcher-doc-assets-", async (dir) => {
        const legacy = new DocumentAssetStore(join(dir, "document-assets"));
        await withTestStore(
            async (store) => {
                await seedUsers(store, [owner]);
                const docs = new DocumentsService(store, Date.now, legacy);
                const { id } = await docs.create(owner, { body: "first" });
                const asset = await new DocumentAssetsService(
                    store,
                    Date.now,
                    legacy,
                ).upload(owner, id, png);
                await docs.softDelete(owner, id, 1);
                const storage = DocumentAssetStore.forDatabase(
                    store.storagePath,
                );
                await storage.write(crypto.randomUUID(), file.bytes);
                await writeFile(
                    join(storage.storageDir, `.tmp-${crypto.randomUUID()}`),
                    file.bytes,
                );
                await withTestStore(
                    async (other) => {
                        await sweepDocumentAssetFiles(other, legacy);
                        await sweepDocumentAssetFiles(other, storage);
                        await sweepDocumentAssetFiles(
                            other,
                            DocumentAssetStore.forDatabase(other.storagePath),
                        );
                        assertEquals(
                            await legacy.readBytes(`fs:${asset.assetId}.bin`),
                            png.bytes,
                        );
                    },
                    join(dir, "other.sqlite"),
                );
                await sweepDocumentAssetFiles(store, storage);
                assertEquals(await readdir(storage.storageDir), [
                    `${asset.assetId}.bin`,
                ]);
                await docs.restore(owner, id);
                const reopened = new DocumentAssetsService(store, Date.now);
                assertEquals(
                    (await reopened.read(owner, id, asset.assetId)).bytes,
                    png.bytes,
                );
            },
            join(dir, "first.sqlite"),
        );
    });
});

test("B04: destination read-back corruption and failed unlink remain charged even after permanent deletion", async () => {
    class FaultyStorage extends DocumentAssetStore {
        fail = false;
        override async write(id: string, bytes: Uint8Array) {
            return await super.write(
                id,
                this.fail ? new Uint8Array(bytes.length) : bytes,
            );
        }
        override async remove(ref: string) {
            if (this.fail) throw new Error("disk busy");
            return await super.remove(ref);
        }
    }
    const storage = new FaultyStorage(":memory:");
    await using ctx = await setup(storage);
    const source = await ctx.assets.upload(owner, ctx.id, file);
    storage.fail = true;
    await assertRejects(
        () =>
            ctx.docs.create(owner, {
                copyFromId: ctx.id,
                requestId: crypto.randomUUID(),
                body: `[file](asset://${source.assetId})`,
            }),
        DocumentValidationError,
    );
    await ctx.docs.permanentDelete(owner, ctx.id);
    const pending = () =>
        ctx.store.read((db) => db.select().from(documentAssetReclaims));
    assertEquals(
        (await pending()).map((r) => r.byteSize),
        [file.bytes.length, file.bytes.length],
    );
    storage.fail = false;
    await retryDocumentAssetCollection(ctx.store, storage);
    assertEquals(await pending(), []);
    assertEquals(await storage.listFiles(), []);
});

async function leaveOneFileOfQuota(
    store: DatabaseStore,
    row: typeof documentAssets.$inferSelect,
) {
    const remaining = DOCUMENT_USER_ASSETS_QUOTA_BYTES - 2 * file.bytes.length;
    const chunk = 25 * 1024 * 1024;
    await store.run((db) =>
        db.insert(documentAssets).values(
            Array.from({ length: Math.ceil(remaining / chunk) }, (_, i) => {
                const id = crypto.randomUUID();
                return {
                    ...row,
                    id,
                    storageRef: `fs:${id}.bin`,
                    byteSize: Math.min(chunk, remaining - i * chunk),
                };
            }),
        ),
    );
}

test("B04: failed reclamation still charges quota until retry removes the last file", async () => {
    class FailingRemoval extends DocumentAssetStore {
        fail = true;
        override async remove(ref: string) {
            if (this.fail) throw new Error("disk busy");
            await super.remove(ref);
        }
    }
    const storage = new FailingRemoval(":memory:");
    await using ctx = await setup(storage);
    const { id, assets, store } = ctx;
    const asset = await assets.upload(owner, id, file);
    const [row] = await store.read((db) =>
        db
            .select()
            .from(documentAssets)
            .where(eq(documentAssets.id, asset.assetId)),
    );
    await leaveOneFileOfQuota(store, row);
    await assets.delete(owner, id, asset.assetId);
    await assets.upload(owner, id, file);
    await assertRejects(
        () => assets.upload(owner, id, file),
        DocumentValidationError,
    );
    storage.fail = false;
    await retryDocumentAssetCollection(store, storage);
    assertEquals(await storage.readBytes(`fs:${asset.assetId}.bin`), null);
    await assets.upload(owner, id, file);
});

test("B04: first reference definition owns the bytes and is the only rewritten destination", async () => {
    await using ctx = await setup();
    const a = await ctx.assets.upload(owner, ctx.id, file);
    const def = "[REF]: asset://" + a.assetId;
    const link = "[read][ref]\n\n";
    const external = "[ref]: https://example.org";
    const body = link + def + "\n" + external;
    assertEquals(
        [...documentAssetReferences(link + external + "\n" + def)],
        [],
    );
    assertEquals([...documentAssetReferences(link + "[ref]: <>\n" + def)], []);
    await ctx.docs.update(owner, ctx.id, {
        version: 1,
        body,
        origin: "manual",
    });
    await assertRejects(
        () => ctx.assets.delete(owner, ctx.id, a.assetId),
        DocumentValidationError,
    );
    const copy = await ctx.docs.create(owner, {
        requestId: crypto.randomUUID(),
        copyFromId: ctx.id,
        body,
    });
    const [target] = await ctx.assets.list(owner, copy.id);
    assertEquals(copy.body, body.replace(a.assetId, target.assetId));
    assertEquals(
        (await ctx.assets.read(owner, copy.id, target.assetId)).bytes,
        file.bytes,
    );
});

test("B04: mounted-only byte corruption invalidates restore confirmation", async () => {
    await using ctx = await setup();
    const a = await ctx.assets.upload(owner, ctx.id, file);
    await ctx.docs.update(owner, ctx.id, {
        version: 1,
        body: "later",
        origin: "manual",
    });
    const before = await ctx.docs.previewRestore(owner, ctx.id, 1, 2);
    assertEquals(before.missing, []);
    await ctx.storage.write(a.assetId, new Uint8Array(file.bytes.length));
    const corrupt = await ctx.docs.previewRestore(owner, ctx.id, 1, 2);
    assertEquals(corrupt.missing, [file.originalName + " (" + a.assetId + ")"]);
    assert(corrupt.fingerprint !== before.fingerprint);
    await assertRejects(
        () => ctx.docs.restoreVersion(owner, ctx.id, 1, 2, before.fingerprint),
        DocumentValidationError,
    );
});

test("paste: lost responses reuse hidden bytes; expiry frees only unpublished copies", async () => {
    await using ctx = await setup();
    const { id, assets, docs, storage, store } = ctx;
    const source = await assets.upload(owner, id, file);
    const target = await docs.create(owner, { body: "target" });
    const input = {
        version: 1,
        sourceId: id,
        body: "[a](asset://" + source.assetId + ")",
    };
    const paste = () => docs.copyLinkedAssets(owner, target.id, input);
    const { body } = await paste();
    const [ref] = documentAssetReferences(body);
    assertEquals(await paste(), { body });
    assertEquals((await storage.listFiles()).length, 2);
    assertEquals(await assets.list(owner, target.id), []);
    assertEquals((await assets.read(owner, target.id, ref)).bytes, file.bytes);
    await retryDocumentAssetCollection(store, storage);
    await storage.write(ref, new Uint8Array(file.bytes.length));
    const save = () =>
        docs.update(owner, target.id, { body, version: 1, origin: "manual" });
    await assertRejects(save, DocumentValidationError);
    await storage.write(ref, file.bytes);
    const other = await docs.copyLinkedAssets(owner, target.id, {
        ...input,
        body: input.body + "!",
    });
    const [expired] = documentAssetReferences(other.body);
    await save();
    await expirePasteAssets(store, storage, Date.now() + 90_000_000);
    assertEquals(await storage.readBytes("fs:" + expired + ".bin"), null);
    assertEquals(
        (await assets.list(owner, target.id)).map((r) => r.assetId),
        [ref],
    );
    assertEquals((await assets.read(owner, target.id, ref)).bytes, file.bytes);
    await assertRejects(
        () =>
            docs.update(owner, target.id, {
                body: other.body,
                version: 2,
                origin: "manual",
            }),
        DocumentValidationError,
    );
});

test("paste: rewrites entity and escape destinations without changing labels, titles or code", async () => {
    await using ctx = await setup();
    const { id, docs, assets } = ctx;
    const { assetId } = await assets.upload(owner, id, file);
    const target = await docs.create(owner, { body: "target" });
    const encoded = "&#97;sset://" + assetId;
    const escaped = "asset\\://" + assetId;
    const markdown = (url: string, definition: string) =>
        '[' + encoded + '](<' + url + '> "' + encoded + '") ![图](' + url + ') ' +
        '[附件][a] `' + encoded + '`\n\n[a]: ' + definition + ' "标题"';
    const pasted = await docs.copyLinkedAssets(owner, target.id, {
        version: 1,
        sourceId: id,
        body: markdown(encoded, escaped),
    });
    const [ref] = documentAssetReferences(pasted.body);
    assert(ref && ref !== assetId);
    assertEquals(pasted.body, markdown("asset://" + ref, "asset://" + ref));
    assertEquals((await assets.read(owner, target.id, ref)).bytes, file.bytes);
});

test("paste: encoded URLs survive autosave, undo and redo until explicit removal", async () => {
    await using ctx = await setup();
    const { id, docs, assets, storage, store } = ctx;
    const source = await assets.upload(owner, id, file);
    const target = await docs.create(owner, { body: "target" });
    const pasted = await docs.copyLinkedAssets(owner, target.id, {
        version: 1,
        sourceId: id,
        body: "[a](asset://" + source.assetId + ")",
    });
    const [ref] = documentAssetReferences(pasted.body);
    const body = pasted.body.replace("asset://paste-", "&#97;sset://&#112;aste-");
    await docs.update(owner, target.id, { version: 1, body });
    await expirePasteAssets(store, storage, Date.now() + 90_000_000);
    await docs.update(owner, target.id, { version: 2, body: "target" });
    assertEquals((await assets.read(owner, target.id, ref)).bytes, file.bytes);
    await docs.update(owner, target.id, { version: 3, body });
    await assertRejects(() => assets.delete(owner, target.id, ref), DocumentValidationError);
    await docs.update(owner, target.id, { version: 4, body: "target" });
    assertEquals(await assets.delete(owner, target.id, ref), { retained: false });
    assertEquals(await storage.readBytes("fs:" + ref + ".bin"), null);
    await assertRejects(
        () => docs.update(owner, target.id, { version: 5, body }),
        DocumentValidationError,
    );
});

test("reviewed edits can remove but not retain missing references", async () => {
    await using ctx = await setup();
    const { id, docs } = ctx;
    const broken = "![x](asset://missing)";
    await docs.update(owner, id, { version: 1, body: broken });
    const { fingerprint } = await docs.checkWritingVersion(owner, id, 2);
    assert(fingerprint);
    const input = { version: 2, reviewFingerprint: fingerprint };
    await assertRejects(
        () => docs.update(owner, id, { ...input, body: broken + "!" }),
        DocumentValidationError,
    );
    const saved = await docs.update(owner, id, { ...input, body: "fixed" });
    assertEquals(saved.body, "fixed");
});

test("private reads and conflicts discard plaintext when decryption spans a regrant", async () => {
    await using ctx = await setup();
    const { id, docs, lockGrants } = ctx;
    const grant = () => lockGrants.grant(owner, "token", "on_leave", id);
    grant();
    await docs.lockDocument(owner, id, { version: 1 }, "token");
    grant();
    const check = lockGrants.isUnlocked.bind(lockGrants);
    lockGrants.isUnlocked = (...args) => {
        const allowed = check(...args);
        queueMicrotask(grant);
        return allowed;
    };
    await assertRejects(() => docs.get(owner, id, "token"), DocumentLockedError);
    await assertRejects(
        () => docs.update(owner, id, { version: 1, body: "stale" }, "token"),
        DocumentLockedError,
    );
});

for (const action of ["lock", "delete"] as const) {
    test(`post-commit collection: concurrent ${action} prevents stale plaintext without losing events`, async () => {
        class DelayedStorage extends DocumentAssetStore {
            beforeCollection?: () => Promise<void>;
            override async withLock<T>(fn: () => Promise<T>): Promise<T> {
                const pending = this.beforeCollection;
                this.beforeCollection = undefined;
                await pending?.();
                return super.withLock(fn);
            }
        }
        const storage = new DelayedStorage(":memory:");
        await using ctx = await setup(storage);
        const { docs, id, assets, store, lockGrants } = ctx;
        const { assetId } = await assets.upload(owner, id, file);
        await docs.update(owner, id, {
            version: 1,
            body: "[a](asset://" + assetId + ")",
        });
        await store.run((db) => db.update(documentAssets).set({ mounted: false })
            .where(eq(documentAssets.id, assetId)));
        const versions: number[] = [];
        const unsubscribe = docs.events.on(owner, (event) => {
            if (event.documentId === id) versions.push(event.version);
        });
        storage.beforeCollection = async () => {
            if (action === "lock") {
                lockGrants.grant(owner, "other-session", "on_leave", id);
                await docs.lockDocument(owner, id, { version: 3 }, "other-session");
            } else {
                await docs.softDelete(owner, id, 3);
            }
        };
        await assertRejects(
            () => docs.update(owner, id, { version: 2, body: "sensitive" }),
            action === "lock" ? DocumentLockedError : DocumentNotFoundError,
        );
        unsubscribe();
        assertEquals(versions, [3, 4]);
    });
}

test("regrant during post-commit collection cannot release the previous plaintext", async () => {
    class RotatingStorage extends DocumentAssetStore {
        rotate?: () => void;
        override async withLock<T>(fn: () => Promise<T>): Promise<T> {
            const result = await super.withLock(fn);
            this.rotate?.();
            return result;
        }
    }
    const storage = new RotatingStorage(":memory:");
    await using ctx = await setup(storage);
    const { id, docs, assets, lockGrants, store } = ctx;
    const { assetId } = await assets.upload(owner, id, file);
    await docs.update(owner, id, { version: 1, body: "[a](asset://" + assetId + ")" });
    await store.run((db) => db.update(documentAssets).set({ mounted: false })
        .where(eq(documentAssets.id, assetId)));
    const grant = () => lockGrants.grant(owner, "token", "on_leave", id);
    grant();
    await docs.lockDocument(owner, id, { version: 2 }, "token");
    grant();
    storage.rotate = grant;
    await assertRejects(
        () => docs.update(owner, id, { version: 3, body: "private" }, "token"),
        DocumentLockedError,
    );
    assertEquals((await docs.get(owner, id, "token")).body, "private");
});

test("paste: no current slot before promotion; commit rechecks all current attachments", async () => {
    await using ctx = await setup();
    const { id, assets, docs } = ctx;
    const source = await assets.upload(owner, id, file);
    const target = await docs.create(owner, { body: "target" });
    const { body } = await docs.copyLinkedAssets(owner, target.id, {
        version: 1,
        sourceId: id,
        body: "[a](asset://" + source.assetId + ")",
    });
    for (let i = 0; i < 50; i++) await assets.upload(owner, target.id, file);
    const commit = () =>
        docs.update(owner, target.id, { version: 1, body, origin: "manual" });
    await assertRejects(commit, DocumentValidationError);
    const [first] = await assets.list(owner, target.id);
    await assets.delete(owner, target.id, first.assetId);
    await commit();
    assertEquals((await assets.list(owner, target.id)).length, 50);
});

test("paste: lease bytes and failed expiry unlink stay charged until physical reclamation", async () => {
    class BusyStorage extends DocumentAssetStore {
        busy = true;
        override async remove(ref: string) {
            if (this.busy) throw new Error("disk busy");
            await super.remove(ref);
        }
    }
    const storage = new BusyStorage(":memory:");
    await using ctx = await setup(storage);
    const { id, store, docs, assets } = ctx;
    const source = await assets.upload(owner, id, file);
    const target = await docs.create(owner, { body: "target" });
    const [row] = await store.read((db) => db.select().from(documentAssets));
    await leaveOneFileOfQuota(store, row);
    const { body } = await docs.copyLinkedAssets(owner, target.id, {
        version: 1,
        sourceId: id,
        body: "[a](asset://" + source.assetId + ")",
    });
    const [ref] = documentAssetReferences(body);
    const upload = () => assets.upload(owner, target.id, file);
    await assertRejects(upload, DocumentValidationError);
    await expirePasteAssets(store, storage, Date.now() + 90_000_000);
    assertEquals(await storage.readBytes("fs:" + ref + ".bin"), file.bytes);
    await assertRejects(upload, DocumentValidationError);
    storage.busy = false;
    await retryDocumentAssetCollection(store, storage);
    assertEquals(await storage.readBytes("fs:" + ref + ".bin"), null);
    await upload();
});
