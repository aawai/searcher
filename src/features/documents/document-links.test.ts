import { test, expect } from "vitest";
import { eq } from "drizzle-orm";
import {
    documentBindings,
    documentLinkIds,
    documentLinkMarkdown,
    rewriteDocumentLinks,
} from "@shared/document-links.ts";
import { documentAssetReferences } from "@shared/markdown.ts";
import { documentLinks, documents } from "../../db/schema.ts";
import { backfillDocumentMaterializedData } from "../../db/m4-backfill.ts";
import { PNG_HEADER } from "../../testing/helpers.ts";
import { DocumentAssetStore } from "./asset-store.ts";
import { DocumentAssetsService } from "./assets.ts";
import {
    DocumentConflictError,
    DocumentLockedError,
    DocumentNotFoundError,
} from "./errors.ts";
import { DocumentLockGrantStore } from "./lock-grants.ts";
import { DocumentsService } from "./service.ts";
import { openDocsStore, seedUsers } from "./test-helpers.ts";

const user = "links-owner";
async function fixture() {
    const ctx = await openDocsStore();
    await seedUsers(ctx.store, [user, "other"]);
    const storage = new DocumentAssetStore(":memory:");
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
    return { ...ctx, docs, lockGrants, assets };
}

test("迁入按出现位置重写文档链接，保留章节、别名、表格、旧标题和代码示例", () => {
    const link = documentLinkMarkdown("old", "预算[一]", "章节(一)");
    const table =
        '<table><tbody><tr><td><a href="/documents/old">预算</a></td></tr></tbody></table>';
    const untouched = `[[预算]] /documents/old \`${link}\`\n\n~~~\n${link}\n~~~`;
    const source = `${untouched}\n\n${link} [外部](/documents/out)\n\n${table}`;
    const mapped = rewriteDocumentLinks(source, new Map([["old", "new"]]));
    expect(mapped).toBe(
        `${untouched}\n\n${link.replace("/old", "/new")} 外部\n\n${table.replace("/old", "/new")}`,
    );
    expect(documentLinkIds(mapped)).toEqual(["new"]);
    const titled = '[/documents/old](/documents/old "see /documents/old")';
    expect(rewriteDocumentLinks(titled, new Map([["old", "new"]]))).toBe(
        '[/documents/old](/documents/new "see /documents/old")',
    );
    expect(documentBindings(mapped).map((item) => item.section)).toEqual([
        "章节(一)",
        null,
    ]);
});

test("B09: 旧标题永不自动绑定，同名目标改名、锁定、恢复、版本还原和重建按 ID 追踪", async () => {
    await using ctx = await fixture();
    const { docs, store, lockGrants } = ctx;
    const a = await docs.create(user, { title: "预算" });
    const b = await docs.create(user, { title: "预算" });
    const foreign = await docs.create("other", { title: "预算" });
    const legacy = await docs.create(user, { body: `[[预算]] [[id:${a.id}]]` });
    const body = `甲方 ${documentLinkMarkdown(a.id, "预算")}，乙方 ${documentLinkMarkdown(b.id, "预算")} ${documentLinkMarkdown(foreign.id, "预算")}`;
    const doc = await docs.create(user, { body });
    const outgoing = async (id: string) =>
        (await docs.getBacklinks(user, id)).outlinks
            .map((item) => item.id)
            .sort();
    const both = [a.id, b.id].sort();
    expect(await outgoing(doc.id)).toEqual(both);
    expect(await outgoing(legacy.id)).toEqual([]);
    await docs.update(user, a.id, {
        title: "新版",
        version: 1,
        origin: "manual",
    });
    expect(await outgoing(legacy.id)).toEqual([]);
    expect(
        (await docs.getBacklinks(user, a.id)).backlinks.map(
            (item) => item.snippet,
        ),
    ).toEqual([expect.stringContaining("甲方 预算")]);
    await docs.softDelete(user, b.id, 1);
    await docs.create(user, { title: "预算" });
    expect(await outgoing(doc.id)).toEqual([a.id]);
    await docs.restore(user, b.id);
    expect(await outgoing(doc.id)).toEqual(both);
    lockGrants.grant(user, "token", "on_leave", doc.id);
    await docs.lockDocument(user, doc.id, { version: 1 }, "token");
    expect((await docs.getBacklinks(user, a.id)).backlinks).toEqual([]);
    await expect(outgoing(doc.id)).rejects.toThrow(DocumentLockedError);
    lockGrants.grant(user, "token", "on_leave", doc.id);
    const unlocked = await docs.unlockDocumentPermanently(
        user,
        doc.id,
        "token",
    );
    expect(unlocked.body).toBe(body);
    expect(await outgoing(doc.id)).toEqual(both);
    const changed = await docs.update(user, doc.id, {
        version: unlocked.version,
        body: "[[预算]]",
        origin: "manual",
    });
    expect(await outgoing(doc.id)).toEqual([]);
    const plan = await docs.previewRestore(
        user,
        doc.id,
        doc.version,
        changed.version,
    );
    await docs.restoreVersion(
        user,
        doc.id,
        doc.version,
        changed.version,
        plan.fingerprint,
    );
    expect(await outgoing(doc.id)).toEqual(both);
    await store.run(async (db) => {
        await db.delete(documentLinks);
        await db
            .update(documents)
            .set({ metaSynced: 0 })
            .where(eq(documents.userId, user));
    });
    await backfillDocumentMaterializedData(store);
    expect(await outgoing(doc.id)).toEqual(both);
    expect(await outgoing(legacy.id)).toEqual([]);
});

test("跨文档粘贴只复制选区文件，拒绝越权、旧版本、重锁，删除源后按目标读回", async () => {
    await using ctx = await fixture();
    const { docs, assets, lockGrants } = ctx;
    const src = await docs.create(user, { title: "源" });
    const target = await docs.create(user, { title: "目标" });
    const file = {
        originalName: "选中.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("附件"),
    };
    const a = await assets.upload(user, src.id, file);
    const b = await assets.upload(user, src.id, {
        originalName: "图.png",
        mimeType: "image/png",
        bytes: PNG_HEADER,
    });
    await assets.upload(user, src.id, { ...file, originalName: "未选中.txt" });
    const input = {
        sourceId: src.id,
        version: 1,
        body: `|资料|\n|---|\n|[附件](asset://${a.assetId})|\n\n![图](asset://${b.assetId})`,
    };
    await expect(
        docs.copyLinkedAssets("other", target.id, input),
    ).rejects.toThrow(DocumentNotFoundError);
    await expect(
        docs.copyLinkedAssets(user, target.id, { ...input, version: 2 }),
    ).rejects.toThrow(DocumentConflictError);
    const { body } = await docs.copyLinkedAssets(user, target.id, input);
    const refs = documentAssetReferences(body);
    expect(refs.size).toBe(2);
    expect(refs.has(a.assetId) || refs.has(b.assetId)).toBe(false);
    await docs.update(user, target.id, { version: 1, body, origin: "manual" });
    lockGrants.grant(user, "token", "on_leave", src.id);
    await docs.lockDocument(user, src.id, { version: 1 }, "token");
    await expect(
        docs.copyLinkedAssets(user, target.id, { ...input, version: 2 }),
    ).rejects.toThrow(DocumentLockedError);
    lockGrants.grant(user, "token", "on_leave", src.id);
    await docs.permanentDelete(user, src.id, undefined, "token");
    const copied = await assets.list(user, target.id);
    expect(copied).toHaveLength(2);
    for (const item of copied) {
        expect(refs.has(item.assetId)).toBe(true);
        expect(
            (await assets.read(user, target.id, item.assetId)).bytes,
        ).toEqual(item.kind === "image" ? PNG_HEADER : file.bytes);
    }
});
