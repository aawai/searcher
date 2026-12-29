import { expect, test, vi } from "vitest";
import { DocumentAssetStore } from "../documents/asset-store.ts";
import { importConflicts } from "../../shared/document-import.ts";
import { eq } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import {
    documentAssetReclaims,
    documentAssets,
    documents,
} from "../../db/schema.ts";
import { type TestAppContext, withTestApp } from "../../testing/helpers.ts";
import type {
    DocumentImportOptions,
    DocumentImportPreview,
} from "../../shared/document-import.ts";
import {
    DOCUMENT_MAX_ASSETS_PER_DOC,
    DOCUMENT_USER_ASSETS_QUOTA_BYTES,
    type DocumentDto,
} from "../../shared/documents.ts";

const api = "/api/portability/documents";
function upload(files: Record<string, string>, options: DocumentImportOptions) {
    const form = new FormData();
    const archive = zipSync(
        Object.fromEntries(
            Object.entries(files).map(([path, text]) => [path, strToU8(text)]),
        ),
    );
    form.append("file", new File([new Uint8Array(archive)], "batch.zip"));
    form.append("options", JSON.stringify(options));
    return form;
}

function client(ctx: TestAppContext, token: string) {
    return {
        preview: (
            files: Record<string, string>,
            options: DocumentImportOptions = { batchId: crypto.randomUUID() },
        ) =>
            ctx.ok<DocumentImportPreview>(`${api}/preview`, {
                token,
                method: "POST",
                body: upload(files, options),
            }),
        execute: ({ batchId, previewId }: DocumentImportPreview) =>
            ctx.ok<DocumentImportPreview>(`${api}/import`, {
                token,
                method: "POST",
                body: { batchId, previewId },
            }),
    };
}

test("receipt binds raw bytes and resources; a subset cannot overwrite an omitted success", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("batch");
        const { preview, execute } = client(ctx, token);
        const batchId = crypto.randomUUID();
        const files = { "a/A.md": "[file](f.txt)", "a/f.txt": "one" };
        const initial = await execute(await preview(files, { batchId }));
        const [first] = initial.items;
        expect(first.status).toBe("success");
        const retry = await preview(files, {
            batchId,
            previousPreviewId: initial.previewId,
        });
        let previousPreviewId = retry.previewId;
        expect(retry.items[0]).toMatchObject({
            status: "success",
            targetId: first.targetId,
        });
        for (const changed of [
            { ...files, "a/f.txt": "two" },
            { ...files, "a/A.md": "changed" },
            { "a/A.md": files["a/A.md"] },
        ]) {
            const plan = await preview(
                { "B.md": "[A](a/A.md)", ...changed },
                { batchId, previousPreviewId },
            );
            previousPreviewId = plan.previewId;
            expect(plan.items.map((i) => i.status)).toEqual([
                "failed",
                "failed",
            ]);
        }
        const subset = await preview(
            { "b/A.md": "replacement" },
            {
                batchId,
                previousPreviewId,
                choices: [
                    {
                        path: "b/A.md",
                        action: "overwrite",
                        targetId: first.targetId,
                    },
                ],
            },
        );
        expect((await execute(subset)).items[0].status).toBe("failed");
        expect(
            (
                await ctx.ok<DocumentDto>(`/api/documents/${first.targetId}`, {
                    token,
                })
            ).version,
        ).toBe(1);
    });
});

test("overwrite review matches published links and files; first execution redacts a newly locked conflict", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("review");
        const { preview, execute } = client(ctx, token);
        const files = {
            "A.md": "[B](B.md) [file](f.txt)",
            "B.md": "B",
            "f.txt": "one",
        };
        const doc = await ctx.ok<DocumentDto>("/api/documents", {
            token,
            method: "POST",
            body: { title: "A", body: files["A.md"] },
        });
        const plan = await preview(files, {
            batchId: crypto.randomUUID(),
            choices: [{ path: "A.md", action: "overwrite", targetId: doc.id }],
        });
        const [a, b] = plan.items;
        expect([...importConflicts(plan, a)][0].sameBody).toBe(false);
        expect(a.review?.before.body).toBe(files["A.md"]);
        const after = a.review!.after;
        expect(after.body).toContain(`/documents/${b.targetId}`);
        expect(after.body).toContain(`asset://${after.assets[0].id}`);
        expect((await execute(plan)).items[0].status).toBe("success");
        expect(
            (await ctx.ok<DocumentDto>(`/api/documents/${doc.id}`, { token }))
                .body,
        ).toBe(after.body);
        const next = await preview({ "A.md": "other" });
        expect([...importConflicts(next, next.items[0])][0].id).toBe(doc.id);
        await ctx.store.run((db) =>
            db
                .update(documents)
                .set({ isLocked: true })
                .where(eq(documents.id, doc.id)),
        );
        expect(JSON.stringify(await execute(next))).not.toContain(doc.id);
    });
});

test("preview budgets cycles together and includes retained mounted files in overwrite count", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("quota");
        const { preview, execute } = client(ctx, token);
        const seed = await execute(
            await preview({ "A.md": "[x](x.txt)", "x.txt": "1" }),
        );
        const targetId = seed.items[0].targetId;
        await ctx.store.run((db) =>
            db.update(documentAssets).set({ mounted: true }),
        );
        const paths = Array.from(
            { length: DOCUMENT_MAX_ASSETS_PER_DOC },
            (_, i) => `${i}.txt`,
        );
        const full = await preview(
            {
                "A.md": paths.map((path) => `[x](${path})`).join(" "),
                ...Object.fromEntries(paths.map((path) => [path, "a"])),
            },
            {
                batchId: crypto.randomUUID(),
                choices: [{ path: "A.md", action: "overwrite", targetId }],
            },
        );
        expect(full.items[0].message).toContain("覆盖后附件超过");
        await ctx.store.run(async (db) => {
            const [asset] = await db.select().from(documentAssets);
            await db.insert(documentAssetReclaims).values({
                userId: asset.userId,
                storageRef: `fs:${crypto.randomUUID()}.bin`,
                createdAt: 1,
                byteSize: DOCUMENT_USER_ASSETS_QUOTA_BYTES - asset.byteSize - 1,
            });
        });
        const cycle = await preview({
            "B.md": "[C](C.md) [x](x.txt)",
            "C.md": "[B](B.md) [x](x.txt)",
            "x.txt": "1",
        });
        expect(cycle.items.map((i) => i.status)).toEqual(["failed", "failed"]);
        expect(
            (await preview({ "B.md": "[x](x.txt)", "x.txt": "1" })).items[0]
                .status,
        ).toBe("ready");
    });
});

test("lost replacement responses replay only the same request and preserve receipts", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("retry");
        const { preview, execute } = client(ctx, token);
        const initial = await execute(await preview({
            "A.md": "saved",
            "B.md": "[missing](missing.txt)",
        }));
        const options = {
            batchId: initial.batchId,
            previousPreviewId: initial.previewId,
            requestId: crypto.randomUUID(),
        };
        const files = { "A.md": "saved", "B.md": "fixed" };
        const replacement = await preview(files, options);
        expect(replacement.previewId).not.toBe(options.requestId);
        expect(replacement.requestId).toBe(options.requestId);
        expect(await ctx.ok(api + "/" + initial.batchId, { token })).toEqual(replacement);
        expect(await preview(files, options)).toEqual(replacement);
        const altered = async (body: FormData) => {
            const response = await ctx.request(api + "/preview", {
                token,
                method: "POST",
                body,
            });
            expect(response.status).toBe(409);
        };
        await altered(upload({ ...files, "B.md": "other" }, options));
        await altered(upload(files, { ...options, plain: true }));
        await altered(upload(files, { ...options, previousPreviewId: replacement.previewId }));
        const result = await execute(replacement);
        expect(result.items.map((i) => i.status)).toEqual(["success", "success"]);
        expect(await preview(files, options)).toEqual(result);
        await altered(upload(files, { ...options, choices: [{ path: "A.md", action: "skip" }] }));
        expect(await ctx.ok(api + "/" + initial.batchId, { token })).toEqual(result);
    });
});

test("preview replay rechecks a revoked overwrite before returning sensitive fields", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("retry-lock");
        const { preview, execute } = client(ctx, token);
        const seed = await execute(await preview({ "A.md": "sensitive" }));
        const targetId = seed.items[0].targetId;
        const options: DocumentImportOptions = {
            batchId: crypto.randomUUID(),
            requestId: crypto.randomUUID(),
            choices: [{ path: "A.md", action: "overwrite", targetId }],
        };
        const files = { "A.md": "new" };
        const original = await preview(files, options);
        expect(original.items[0].review?.before.body).toBe("sensitive");
        await ctx.store.run((db) =>
            db.update(documents).set({ isLocked: true }).where(eq(documents.id, targetId)),
        );
        const retry = await preview(files, options);
        expect(retry.previewId).toBe(original.previewId);
        expect(retry.items[0].status).toBe("failed");
        expect(JSON.stringify(retry)).not.toContain("sensitive");
    });
});

test("ready-only cleanup fences late imports but preserves executed receipts", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("ready");
        const { preview, execute } = client(ctx, token);
        const files = { "A.md": "one" };
        const old = await preview(files);
        const { batchId } = old;
        const url = api + "/" + batchId;
        const cleanup = (id: string) => ctx.request(url + "/" + id + "/ready", {
            token,
            method: "DELETE",
        });
        expect(await ctx.ok(url, { token })).toMatchObject({ executed: false });
        expect((await cleanup(old.previewId)).status).toBe(200);
        const current = await preview(files, { batchId });
        const delayed = await ctx.request(api + "/import", {
            token,
            method: "POST",
            body: { batchId, previewId: old.previewId },
        });
        expect(delayed.status).toBe(409);
        for (const previousPreviewId of [undefined, old.previewId]) {
            const stale = await ctx.request(api + "/preview", {
                token,
                method: "POST",
                body: upload(files, { batchId, previousPreviewId }),
            });
            expect(stale.status).toBe(409);
        }
        const result = await execute(current);
        expect(result.executed).toBe(true);
        expect((await cleanup(current.previewId)).status).toBe(409);
        expect(await ctx.ok(url, { token })).toEqual(result);
    });
});

test("replacement and passive cleanup cannot stop a running import", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("running");
        const { preview, execute } = client(ctx, token);
        const files = { "A.md": "one", "B.md": "two" };
        for (const stop of [false, true]) {
            const plan = await preview(files);
            const { batchId, previewId } = plan;
            const url = api + "/" + batchId + "/" + previewId;
            const entered = Promise.withResolvers<void>();
            const resume = Promise.withResolvers<void>();
            const run = ctx.store.run.bind(ctx.store);
            vi.spyOn(ctx.store, "run").mockImplementationOnce(async (fn) => {
                entered.resolve();
                await resume.promise;
                return run(fn);
            });
            const pending = execute(plan);
            await entered.promise;
            try {
                const replacement = await ctx.request(api + "/preview", {
                    token,
                    method: "POST",
                    body: upload(files, { batchId, previousPreviewId: previewId }),
                });
                expect(replacement.status).toBe(409);
                for (const suffix of ["", "/ready"]) {
                    const response = await ctx.request(url + suffix, {
                        token,
                        method: "DELETE",
                    });
                    expect(response.status).toBe(409);
                }
                if (stop) {
                    const response = await ctx.request(url + "/stop", {
                        token,
                        method: "DELETE",
                    });
                    expect(response.status).toBe(200);
                }
            } finally {
                resume.resolve();
            }
            const result = await pending;
            expect(result.items.map((item) => item.status)).toEqual(
                stop ? ["failed", "failed"] : ["success", "success"],
            );
            expect(await ctx.ok(api + "/" + batchId, { token })).toEqual(result);
        }
    });
});

test("stale cancellation cannot remove a replacement preview or its receipt", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("cancel");
        const { preview, execute } = client(ctx, token);
        const old = await preview({ "A.md": "one" });
        const { batchId } = old;
        const current = await preview({ "A.md": "two" }, {
            batchId,
            previousPreviewId: old.previewId,
        });
        const cancel = () => ctx.request(`${api}/${batchId}/${old.previewId}`, {
            token,
            method: "DELETE",
        });
        expect((await cancel()).status).toBe(409);
        const result = await execute(current);
        expect(result.items[0].status).toBe("success");
        expect((await cancel()).status).toBe(409);
        expect(await ctx.ok(`${api}/${batchId}`, { token })).toEqual(result);
    });
});

test("shared body and title conflicts deduplicate without losing overwrite choices", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("duplicates");
        const { preview, execute } = client(ctx, token);
        const files = Object.fromEntries(
            Array.from({ length: 24 }, (_, i) => [`${i}.md`, "same"]),
        );
        const seed = await execute(await preview(files));
        const targetId = seed.items.at(-1)!.targetId;
        const plan = await preview(files, {
            batchId: crypto.randomUUID(),
            choices: [{ path: "0.md", action: "overwrite", targetId }],
        });
        expect(plan.conflictGroups!.flat()).toHaveLength(48);
        for (const item of plan.items) {
            const matches = [...importConflicts(plan, item)];
            expect(matches).toHaveLength(24);
            expect(matches.every((m) => m.sameBody)).toBe(true);
        }
        expect(plan.items[0].review?.before.title).toBe("23");
        expect((await execute(plan)).items[0]).toMatchObject({
            targetId,
            status: "success",
            version: 2,
        });
    });
});

test("a lock during attachment inspection permanently revokes the first review", async () => {
    const documentAssets = new DocumentAssetStore(":memory:");
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("revoked");
        const { preview, execute } = client(ctx, token);
        const seed = await execute(
            await preview({ "A.md": "secret [file](x.txt)", "x.txt": "1" }),
        );
        const targetId = seed.items[0].targetId;
        const lock = (isLocked: boolean) => ctx.store.run((db) =>
            db.update(documents).set({ isLocked }).where(eq(documents.id, targetId)),
        );
        const inspected = vi.spyOn(documentAssets, "readBytes");
        const read = ctx.store.read.bind(ctx.store);
        const intercept = vi.spyOn(ctx.store, "read").mockImplementation(
            async (fn) => {
                const result = await read(fn);
                if (inspected.mock.calls.length) {
                    intercept.mockRestore();
                    await lock(true);
                }
                return result;
            },
        );
        const plan = await preview({ "A.md": "replacement" }, {
            batchId: crypto.randomUUID(),
            choices: [{ path: "A.md", action: "overwrite", targetId }],
        });
        expect(plan.items[0].status).toBe("failed");
        expect(JSON.stringify(plan)).not.toContain("secret");
        expect([...importConflicts(plan, plan.items[0])]).toEqual([]);
        await lock(false);
        expect(await ctx.ok(`${api}/${plan.batchId}`, { token })).toEqual(plan);
        expect((await execute(plan)).items[0].status).toBe("failed");
    }, { documentAssets });
});

test("foreign and absent destination folders both return 404", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("importer");
        const other = await ctx.seedUser("other");
        const folder = await ctx.ok<{ id: string }>("/api/document-notebooks", {
            token: other.token,
            method: "POST",
            body: { name: "folder" },
        });
        for (const notebookId of [folder.id, crypto.randomUUID()]) {
            const body = upload(
                { "A.md": "A" },
                { notebookId, batchId: crypto.randomUUID() },
            );
            expect(
                (
                    await ctx.request(`${api}/preview`, {
                        token,
                        method: "POST",
                        body,
                    })
                ).status,
            ).toBe(404);
        }
    });
});
