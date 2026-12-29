import { expect, test } from "vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import { eq } from "drizzle-orm";
import { type TestAppContext, withTestApp } from "../../testing/helpers.ts";
import {
    documentAssets,
    documentNotebooks,
    documents,
} from "../../db/schema.ts";
import type {
    DocumentImportOptions,
    DocumentImportPreview,
} from "../../shared/document-import.ts";
import type { DocumentDto } from "../../shared/documents.ts";
import { digest } from "./package.ts";
import { DocumentAssetStore } from "../documents/asset-store.ts";

const api = "/api/portability/documents";
function upload(bytes: Uint8Array, options: DocumentImportOptions) {
    const form = new FormData();
    form.append("file", new File([new Uint8Array(bytes)], "迁入.zip"));
    form.append("options", JSON.stringify(options));
    return form;
}
function client(ctx: TestAppContext, token: string) {
    return {
        preview: (
            bytes: Uint8Array,
            options: DocumentImportOptions = { batchId: crypto.randomUUID() },
        ) =>
            ctx.ok<DocumentImportPreview>(`${api}/preview`, {
                token,
                method: "POST",
                body: upload(bytes, options),
            }),
        execute: ({ batchId, previewId }: DocumentImportPreview) =>
            ctx.ok<DocumentImportPreview>(`${api}/import`, {
                token,
                method: "POST",
                body: { batchId, previewId },
            }),
        get: (id: string) =>
            ctx.ok<DocumentDto>(`/api/documents/${id}`, { token }),
        export: async () =>
            new Uint8Array(
                await (
                    await ctx.request("/api/portability/export", { token })
                ).arrayBuffer(),
            ),
    };
}

test("A ↔ B is atomic, missing attachment, skip, repair and receipt replay leave edited C alone", async () => {
    await withTestApp(async (ctx) => {
        const alice = await ctx.seedUser("alice");
        const bob = await ctx.seedUser("bob");
        const app = client(ctx, alice.token);
        const batchId = crypto.randomUUID();
        const files = {
            "中文/A.md": strToU8("[乙](B.md#预算)"),
            "中文/B.md": strToU8("[甲](A.md) [文件](data.txt)"),
            "中文/C.md": strToU8("独立"),
        };
        const broken = zipSync(files);
        const plan = await app.preview(broken, { batchId });
        expect(plan.items.map((i) => i.status)).toEqual([
            "failed",
            "failed",
            "ready",
        ]);
        expect(plan.items[0].group).toBe(plan.items[1].group);
        expect(
            (await ctx.request(`${api}/${batchId}`, { token: bob.token }))
                .status,
        ).toBe(404);
        const result = await app.execute(plan);
        const c = result.items[2];
        expect(c.status).toBe("success");
        await ctx.ok(`/api/documents/${c.targetId}`, {
            token: alice.token,
            method: "PATCH",
            body: { version: 1, body: "后来编辑" },
        });
        expect(await app.execute(plan)).toEqual(result);
        expect(
            await ctx.ok(`${api}/${batchId}`, { token: alice.token }),
        ).toEqual(result);
        expect(
            (
                await ctx.request(`${api}/${batchId}/${plan.previewId}`, {
                    token: alice.token,
                    method: "DELETE",
                })
            ).status,
        ).toBe(200);
        expect(
            (await ctx.request(`${api}/${batchId}`, { token: alice.token }))
                .status,
        ).toBe(404);
        expect(
            await ctx.ok(
                `/api/document-operations/import/${batchId}.${digest(c.path)}`,
                { token: alice.token },
            ),
        ).toMatchObject({ documentId: c.targetId, version: 1 });
        const repaired = zipSync({
            ...files,
            "中文/data.txt": strToU8("附件"),
        });
        const skip = await app.preview(repaired, {
            batchId,
            choices: [{ path: "中文/B.md", action: "skip" }],
        });
        expect(skip.items.map((i) => i.status)).toEqual([
            "failed",
            "skipped",
            "success",
        ]);
        const retry = await app.preview(repaired, {
            batchId,
            previousPreviewId: skip.previewId,
        });
        expect(
            (
                await ctx.request(`${api}/import`, {
                    token: alice.token,
                    method: "POST",
                    body: { batchId, previewId: skip.previewId },
                })
            ).status,
        ).toBe(409);
        const done = await app.execute(retry);
        expect(done.items.map((i) => i.status)).toEqual([
            "success",
            "success",
            "success",
        ]);
        const [a, b] = done.items;
        const first = await app.get(a.targetId);
        expect(first.body).toBe(
            `[乙](/documents/${b.targetId}#${encodeURIComponent("预算")})`,
        );
        expect((await app.get(b.targetId)).body).toContain(
            `[甲](/documents/${a.targetId})`,
        );
        expect((await app.get(c.targetId)).body).toBe("后来编辑");
        expect((await app.get(c.targetId)).notebookId).toBe(first.notebookId);
        const all = await ctx.store.read((db) =>
            db
                .select()
                .from(documents)
                .where(eq(documents.userId, alice.user.id)),
        );
        expect(all.map((d) => d.title).sort()).toEqual(["A", "B", "C"]);
    });
});

test("personal ZIP across accounts: empty title, same named folders, mounted and repeated files, links and ordinary Markdown", async () => {
    await withTestApp(async (ctx) => {
        const owner = await ctx.seedUser("first");
        const other = await ctx.seedUser("other");
        const app = client(ctx, owner.token);
        const next = client(ctx, other.token);
        const token = owner.token;
        const folder = async () =>
            await ctx.ok<{ id: string }>("/api/document-notebooks", {
                token,
                method: "POST",
                body: { name: "预算.md" },
            });
        const create = (
            title: string | null,
            body: string,
            notebookId: string | null,
        ) =>
            ctx.ok<DocumentDto>("/api/documents", {
                token,
                method: "POST",
                body: { title, body, notebookId },
            });
        const target = await create(
            null,
            "# 自有标题\n\n## 附件\n\n保留",
            (await folder()).id,
        );
        await create("另一个", "说明", (await folder()).id);
        const root = await create("预算", "", null);
        const attach = async (name: string) => {
            const form = new FormData();
            form.set(
                "file",
                new File(["相同内容"], name, { type: "text/plain" }),
            );
            return await ctx.ok<{ assetId: string }>(
                `/api/documents/${root.id}/assets`,
                { token, method: "POST", body: form },
            );
        };
        const file = await attach("规格.txt");
        await attach("挂载.txt");
        const link = `[文档](/documents/${target.id})`;
        const ref = `[文件](asset://${file.assetId})`;
        await ctx.ok(`/api/documents/${root.id}`, {
            token,
            method: "PATCH",
            body: { body: `${link}\n${ref}\n${ref}`, version: 1 },
        });
        const archive = await app.export();
        const files = unzipSync(archive);
        const preview = await next.preview(archive);
        expect(preview.manifest).toBe("valid");
        const migrated = await next.execute(preview);
        expect(migrated.items.map((i) => i.status)).toEqual([
            "success",
            "success",
            "success",
        ]);
        const to = migrated.items.find((item) => item.emptyTitle)!;
        const src = migrated.items.find((item) => item.title === "预算")!;
        const restored = await next.get(to.targetId);
        expect(restored.title).toBeNull();
        expect(restored.body).toBe(target.body);
        const body = (await next.get(src.targetId)).body;
        expect(body).toContain(`[文档](/documents/${to.targetId})`);
        expect(body).not.toContain("## 附件");
        const rows = await ctx.store.read((db) =>
            db
                .select()
                .from(documentAssets)
                .where(eq(documentAssets.documentId, src.targetId)),
        );
        expect(rows.map((row) => row.originalName).sort()).toEqual([
            "挂载.txt",
            "规格.txt",
        ]);
        expect(
            body.split(rows.find((r) => r.originalName === "规格.txt")!.id),
        ).toHaveLength(3);
        const dirs = await ctx.store.read((db) =>
            db
                .select()
                .from(documentNotebooks)
                .where(eq(documentNotebooks.userId, other.user.id)),
        );
        expect(dirs.map((d) => d.name)).toEqual(["预算.md", "预算.md"]);
        const roundTrip = await next.export();
        expect(
            Object.entries(unzipSync(roundTrip))
                .filter(([name]) => name.endsWith(".txt"))
                .map(([, data]) => new TextDecoder().decode(data)),
        ).toEqual(["相同内容", "相同内容"]);
        const reverse = await app.execute(await app.preview(roundTrip));
        expect(reverse.items.every((i) => i.status === "success")).toBe(true);
        files[src.path] = strToU8("# 首行\n\n## 附件\n原文");
        const changed = zipSync(files);
        expect((await next.preview(changed)).manifest).toBe("invalid");
        const plain = await next.execute(
            await next.preview(changed, {
                batchId: crypto.randomUUID(),
                plain: true,
            }),
        );
        expect(
            (
                await next.get(
                    plain.items.find((i) => i.path === src.path)!.targetId,
                )
            ).body,
        ).toBe("# 首行\n\n## 附件\n原文");
    });
});

test("reject traversal, ambiguous file prefixes, corrupt archives and stale overwrite or folder confirmations", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("user");
        const app = client(ctx, token);
        const data = strToU8("正文");
        for (const bytes of [
            zipSync({ "../外部.md": data }),
            zipSync({ "预算.md": data, "预算.MD/子.md": data }),
            zipSync({ "A.md": data, "a.md": data }),
            data,
        ]) {
            expect(
                (
                    await ctx.request(`${api}/preview`, {
                        token,
                        method: "POST",
                        body: upload(bytes, { batchId: crypto.randomUUID() }),
                    })
                ).status,
            ).toBe(400);
        }
        const bytes = zipSync({ "预算.md": data });
        const makeFolder = () =>
            ctx.ok<{ id: string }>("/api/document-notebooks", {
                token,
                method: "POST",
                body: { name: "目标" },
            });
        const folder = await makeFolder();
        const plan = await app.preview(bytes, {
            batchId: crypto.randomUUID(),
            notebookId: folder.id,
        });
        await ctx.store.run((db) =>
            db
                .delete(documentNotebooks)
                .where(eq(documentNotebooks.id, folder.id)),
        );
        const replacement = await makeFolder();
        expect((await app.execute(plan)).items[0].status).toBe("failed");
        const done = await app.execute(
            await app.preview(bytes, {
                batchId: plan.batchId,
                previousPreviewId: plan.previewId,
                notebookId: replacement.id,
            }),
        );
        const { targetId } = done.items[0];
        expect((await app.get(targetId)).notebookId).toBe(replacement.id);
        const options: DocumentImportOptions = {
            batchId: crypto.randomUUID(),
            choices: [{ path: "预算.md", action: "overwrite", targetId }],
        };
        const overwrite = await app.preview(bytes, options);
        await ctx.ok(`/api/documents/${targetId}`, {
            token,
            method: "PATCH",
            body: { version: 1, body: "编辑" },
        });
        expect((await app.execute(overwrite)).items[0].status).toBe("failed");
        expect((await app.get(targetId)).body).toBe("编辑");
        expect(
            (await app.execute(await app.preview(bytes, {
                ...options,
                previousPreviewId: overwrite.previewId,
            }))).items[0].version,
        ).toBe(3);
        expect((await app.get(targetId)).body).toBe("正文");
    });
});

test("write failure rolls back the whole cycle, asset bytes and receipts, independent target survives", async () => {
    class FailingAssets extends DocumentAssetStore {
        fail = true;
        override async write(id: string, bytes: Uint8Array) {
            const ref = await super.write(id, bytes);
            if (this.fail && new TextDecoder().decode(bytes) === "second")
                throw new Error("write failed");
            return ref;
        }
    }
    const assets = new FailingAssets(":memory:");
    await withTestApp(
        async (ctx) => {
            const { token } = await ctx.seedUser("writer");
            const app = client(ctx, token);
            const batchId = crypto.randomUUID();
            const bytes = zipSync({
                "A.md": strToU8("[B](B.md) [second](2.txt)"),
                "B.md": strToU8("[A](A.md) [first](1.txt)"),
                "C.md": strToU8("independent"),
                "1.txt": strToU8("first"),
                "2.txt": strToU8("second"),
            });
            const result = await app.execute(
                await app.preview(bytes, { batchId }),
            );
            expect(result.items.map((item) => item.status)).toEqual([
                "failed",
                "failed",
                "success",
            ]);
            expect(await assets.listFiles()).toEqual([]);
            expect(
                await ctx.store.read((db) =>
                    db.select({ title: documents.title }).from(documents),
                ),
            ).toEqual([{ title: "C" }]);
            const repair = await app.preview(bytes, {
                batchId,
                previousPreviewId: result.previewId,
            });
            expect(repair.items.map((item) => item.status)).toEqual([
                "ready",
                "ready",
                "success",
            ]);
            assets.fail = false;
            const done = await app.execute(repair);
            expect(done.items.map((item) => item.status)).toEqual([
                "success",
                "success",
                "success",
            ]);
            expect(await assets.listFiles()).toHaveLength(2);
        },
        { documentAssets: assets },
    );
});

test("B10 identical Markdown is reversible only with manifest; no private identity or detached data", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("sender");
        const { token: receiver } = await ctx.seedUser("recipient");
        const app = client(ctx, token);
        const next = client(ctx, receiver);
        const create = (title: string | null, body: string) =>
            ctx.ok<DocumentDto>("/api/documents", {
                token,
                method: "POST",
                body: { title, body },
            });
        await create("预算", "一季度");
        await create(null, "# 预算\n\n一季度");
        const secret = await create("隐私标题", "个人内容");
        await create("引用", `[别名](/documents/${secret.id})`);
        await ctx.store.run((db) =>
            db
                .update(documents)
                .set({ isLocked: true })
                .where(eq(documents.id, secret.id)),
        );
        const bytes = await app.export();
        const files = unzipSync(bytes);
        for (const data of Object.values(files)) {
            const text = new TextDecoder().decode(data);
            expect(text).not.toContain(secret.id);
            expect(text).not.toContain("隐私标题");
            expect(text).not.toContain("个人内容");
        }
        const restored = await next.execute(await next.preview(bytes));
        expect(restored.items.map((i) => i.status)).toEqual([
            "success",
            "success",
            "success",
        ]);
        const explicit = restored.items.find(
            (i) => i.title === "预算" && !i.emptyTitle,
        )!;
        const implicit = restored.items.find((i) => i.emptyTitle)!;
        expect(files[explicit.path]).toEqual(files[implicit.path]);
        expect((await next.get(explicit.targetId)).body).toBe("一季度");
        expect((await next.get(implicit.targetId)).body).toBe(
            "# 预算\n\n一季度",
        );
        delete files["documents.json"];
        const ordinary = await next.execute(await next.preview(zipSync(files)));
        expect(ordinary.manifest).toBe("absent");
        for (const item of ordinary.items.filter(
            (i) => i.path !== "notes/引用.md",
        )) {
            expect((await next.get(item.targetId)).body).toBe(
                "# 预算\n\n一季度",
            );
        }
    });
});

test("body and decompression limits are checked before publication, including lying ZIP sizes", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("reader");
        const app = client(ctx, token);
        const bytes = zipSync({
            "too-long.md": strToU8("x".repeat(1_000_001)),
            "remote.md": strToU8(
                "[外部](https://example.invalid/a.txt)\n`[示例](missing.pdf)`",
            ),
        });
        const result = await app.execute(await app.preview(bytes));
        expect(result.items.map((i) => i.status)).toEqual([
            "failed",
            "success",
        ]);
        const malformed = Buffer.from(bytes);
        const header = malformed.readUInt32LE(malformed.length - 6);
        for (const size of [1, 501 * 1024 * 1024]) {
            malformed.writeUInt32LE(size, header + 24);
            const response = await ctx.request(`${api}/preview`, {
                token,
                method: "POST",
                body: upload(malformed, { batchId: crypto.randomUUID() }),
            });
            expect(response.status).toBe(400);
        }
    });
});

test("ancestor moves and resource-only updates invalidate frozen targets, re-preview can redirect dependencies", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("freeze");
        const app = client(ctx, token);
        const folder = async (name: string) =>
            ctx.ok<{ id: string }>("/api/document-notebooks", {
                token,
                method: "POST",
                body: { name },
            });
        const target = await folder("目标");
        const parent = await folder("父级");
        const bytes = zipSync({
            "A.md": strToU8("[目标](B.md)"),
            "B.md": strToU8("新版"),
        });
        const batchId = crypto.randomUUID();
        const stale = await app.preview(bytes, {
            batchId,
            notebookId: target.id,
        });
        await ctx.store.run((db) =>
            db
                .update(documentNotebooks)
                .set({ parentId: parent.id, hierarchyRevision: 2 })
                .where(eq(documentNotebooks.id, target.id)),
        );
        await folder("目标");
        expect((await app.execute(stale)).items.map((i) => i.status)).toEqual([
            "failed",
            "failed",
        ]);
        const existing = await ctx.ok<DocumentDto>("/api/documents", {
            token,
            method: "POST",
            body: { title: "B", body: "原版" },
        });
        const overwrite = await app.preview(bytes, {
            batchId,
            previousPreviewId: stale.previewId,
            choices: [
                { path: "B.md", action: "overwrite", targetId: existing.id },
            ],
        });
        const form = new FormData();
        form.append(
            "file",
            new File(["new"], "挂载.txt", { type: "text/plain" }),
        );
        await ctx.ok(`/api/documents/${existing.id}/assets`, {
            token,
            method: "POST",
            body: form,
        });
        const failure = await app.execute(overwrite);
        expect(failure.items.map((i) => i.status)).toEqual([
            "failed",
            "failed",
        ]);
        expect(failure.items[1].message).toContain("附件");
        const create = await app.preview(bytes, {
            batchId,
            previousPreviewId: overwrite.previewId,
            choices: [{ path: "B.md", action: "create" }],
        });
        const [a, b] = (await app.execute(create)).items;
        expect((await app.get(a.targetId)).body).toBe(
            `[目标](/documents/${b.targetId})`,
        );
        expect((await app.get(existing.id)).body).toBe("原版");
    });
});
