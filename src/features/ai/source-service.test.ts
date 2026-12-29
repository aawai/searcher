import { expect, test } from "vitest";
import { Hono } from "hono";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import type { AppEnv, AppDeps } from "../../serve/env.ts";
import { AiService } from "./service.ts";
import { registerContextRoutes } from "./context.route.ts";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initSync, toMarkdownBytes } from "@firecrawl/anydoc-wasm";
import type { SourceImport, SourceSelection } from "@shared/ai/sources.ts";
import { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import {
    TEST_KEY,
    TEST_USER,
    SECOND_USER,
    ADMIN_USER,
    withAiTestStore,
    PNG_1X1_BYTES,
} from "./test-helpers.ts";
import { AiTaskService } from "./task-service.ts";
import { readAiAsset, withStagedAsset, insertAsset } from "./asset-service.ts";
import { sourceIndexer, indexKind } from "./source-index.ts";
import { validateOriginal } from "./source.route.ts";
import { availableVersions, bindSourceBlobs } from "./source-read.ts";
import { checkedBatch, selectEvidence, verifyEvidence } from "./evidence.ts";
import {
    freezeSources,
    searchSources,
    readSourceBatch,
    readSourceChunk,
    stageSource,
    unlinkSource,
    guardSources,
    listSources,
    sourceImpact,
    deleteOriginal,
    releaseSpaceSources,
    discardPending,
    candidates,
    saveImageSource,
} from "./source-service.ts";

const owner = TEST_USER.id;
function fixture(
    run: (ctx: {
        store: Parameters<Parameters<typeof withAiTestStore>[0]>[0];
        index: (space: string, input: SourceImport) => Promise<SourceSelection>;
    }) => Promise<void>,
) {
    return withAiTestStore(async (store) => {
        await store.nativeTransaction((db) => {
            const insert = db.prepare(
                "INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES(?,?,?,1,1)",
            );
            for (const id of ["A", "B"]) insert.run(id, owner, id);
            insert.run("C", SECOND_USER.id, "A");
        });
        const tasks = new AiTaskService({ store });
        tasks.register(indexKind, sourceIndexer(store, Date.now));
        async function index(space: string, input: SourceImport) {
            const payload = await store.nativeTransaction((db) =>
                stageSource(db, owner, space, input, 1),
            );
            const task = await tasks.submit(owner, {
                kind: indexKind,
                requestKey: crypto.randomUUID(),
                payload,
            });
            expect(await tasks.wait(owner, task.taskId)).toMatchObject({
                status: "succeeded",
                resultId: payload.versionId,
                attempts: [],
            });
            return { ...payload, revision: payload.revision + 1 };
        }
        try {
            await run({ store, index });
        } finally {
            await tasks.shutdown();
        }
    });
}
test("source: freezes the selected subset before FTS, short scans and direct reads; switches only on commit", () =>
    fixture(async ({ store, index }) => {
        const text = "甲".repeat(1199) + "𠮷\n编号 ABC-844 保修 3 年";
        const a = await index("A", { kind: "text", text, title: "报价" });
        const b = await index("A", {
            kind: "text",
            text: "秘密 DEF-000",
            title: "报价",
            separate: true,
        });
        const frozen = await store.nativeTransaction((db) => {
            const scope = freezeSources(db, owner, "A", [a]);
            const hit = searchSources(db, scope, "ABC-844 保修")[0];
            expect(hit.index).toBe(1);
            expect(readSourceChunk(db, scope, hit.chunkId)).toEqual(hit);
            expect(
                readSourceBatch(db, scope, a.versionId)
                    .map((c) => c.text)
                    .join(""),
            ).toBe(text);
            expect(searchSources(db, scope, "秘密")).toEqual([]);
            expect(searchSources(db, scope, "DEF-000")).toEqual([]);
            expect(
                searchSources(db, freezeSources(db, owner, null, []), "保修"),
            ).toEqual([]);
            expect(() => readSourceBatch(db, scope, b.versionId)).toThrow();
            expect(() =>
                readSourceChunk(
                    db,
                    scope,
                    searchSources(
                        db,
                        freezeSources(db, owner, "A", [b]),
                        "秘密",
                    )[0].chunkId,
                ),
            ).toThrow();
            for (const other of [SECOND_USER.id, ADMIN_USER.id])
                expect(() => freezeSources(db, other, null, [a])).toThrow();
            expect(() => freezeSources(db, owner, "B", [a])).toThrow();
            const cancelled = stageSource(
                db,
                owner,
                "A",
                { kind: "text", title: "报价", text: "更新中", replace: a },
                2,
            );
            expect(() => freezeSources(db, owner, "A", [cancelled])).toThrow();
            expect(() => unlinkSource(db, owner, "A", a.sourceId, a.revision, null)).toThrow("资料已变更");
            expect(listSources(db, owner, "A").items.find((s) => s.id === a.sourceId)?.pending?.versionId)
                .toBe(cancelled.versionId);
            discardPending(db, owner, "A", cancelled);
            guardSources(db, scope);
            return scope;
        });
        const next = await index("A", {
            kind: "text",
            title: "报价",
            text: "保修 4 年",
            replace: a,
        });
        await store.nativeTransaction((db) => {
            expect(() => guardSources(db, frozen)).toThrow();
            const old = { ...a, revision: next.revision };
            expect(
                searchSources(
                    db,
                    freezeSources(db, owner, "A", [old]),
                    "保修",
                )[0].text,
            ).toContain("3 年");
            const reuse = stageSource(
                db,
                owner,
                "B",
                { kind: "reuse", reuse: old, title: "报价" },
                3,
            );
            const scope = freezeSources(db, owner, "B", [reuse]);
            const shared = freezeSources(db, owner, null, [reuse, old, reuse]);
            expect(shared.versions.map((v) => v.sourceId)).toEqual([
                reuse.sourceId, old.sourceId,
            ]);
            const evidence = selectEvidence(db, shared, "保修", "analyze", 1600);
            expect(evidence.chunks.map((c) => c.text).join("")).toBe(text);
            expect(evidence.coverage.map((c) => c.expected)).toEqual([2]);
            const batch = evidence.batches[0];
            expect(checkedBatch(batch, "[E1]无依据").has(0)).toBe(true);
            for (const result of [
                "[E1]无依据，实际读取失败",
                "[E2]无依据？无法读取该段",
                "无法核对：[E1]无依据",
                "[E1]无依据\n片段损坏",
                "[E1]「甲」未能核对",
            ]) expect(checkedBatch(batch, result).size).toBe(0);
            const impact = sourceImpact(db, owner, old);
            expect(impact.rows.map((r) => r.spaceId).sort()).toEqual([
                "A",
                "B",
            ]);
            unlinkSource(db, owner, "A", a.sourceId, next.revision, null);
            expect(() => guardSources(db, shared)).toThrow();
            expect(() =>
                deleteOriginal(db, owner, "B", reuse, impact.token),
            ).toThrow();
            expect(searchSources(db, scope, "保修")[0].versionId).toEqual(
                old.versionId,
            );
            releaseSpaceSources(db, owner, "B");
            expect(() => guardSources(db, scope)).toThrow();
            expect(
                db
                    .prepare(
                        `SELECT count(*) n FROM ai_source_fts WHERE ai_source_fts MATCH 'ABC'`,
                    )
                    .get()?.n,
            ).toBe(0);
        });
    }));

test("独立对话解析同一原件时保留不同空间各自的关联修订和序号", () =>
    fixture(async ({ store, index }) => {
        const input = { kind: "text", title: "期限", text: "三年" } as const;
        const first = await index("A", input);
        const a = await index("A", { ...input, text: "五年", replace: first });
        const b = await store.nativeTransaction((db) => stageSource(db, owner, "B", {
            kind: "reuse", title: "期限", reuse: a,
        }, 1));
        const service = new AiService({ store, encryptionKey: TEST_KEY });
        try {
            const routes = new Routes<AppEnv>();
            const app = new Hono<AppEnv>();
            app.use("*", responseMiddleware);
            registerContextRoutes(routes, {
                store, origin: "http://localhost", auth: {} as AppDeps["auth"],
            }, service);
            routes.mount(app, [async (c, next) => {
                c.set("user", TEST_USER);
                await next();
            }]);
            const result = await app.request("/api/ai/context/references", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ context: { sources: [a, b] } }),
            });
            expect((await result.json()).data).toMatchObject([
                { id: a.sourceId, versionId: a.versionId, version: 2, revision: a.revision },
                { id: b.sourceId, versionId: a.versionId, version: 1, revision: b.revision },
            ]);
        } finally {
            await service.tasks.shutdown();
        }
    }));

test("共享原件删除预览及提交均不能丢弃另一空间的待索引版本", () =>
    fixture(async ({ store, index }) => {
        const a = await index("A", { kind: "text", title: "期限", text: "三年" });
        await store.nativeTransaction((db) => {
            const b = stageSource(db, owner, "B", { kind: "reuse", title: "期限", reuse: a }, 1);
            const { token } = sourceImpact(db, owner, a);
            const pending = stageSource(db, owner, "B", {
                kind: "text", title: "期限", text: "五年", replace: b,
            }, 2);
            expect(() => sourceImpact(db, owner, a)).toThrow("待索引版本");
            expect(() => deleteOriginal(db, owner, "A", a, token)).toThrow("待索引版本");
            expect(listSources(db, owner, "B").items[0]?.pending?.versionId).toBe(pending.versionId);
            expect(freezeSources(db, owner, null, [a, b]).versions.map((v) => v.sourceId))
                .toEqual([a.sourceId, b.sourceId]);
        });
    }));

test("删除共享历史版本须等另一空间的待索引版本处理完毕", () =>
    fixture(async ({ store, index }) => {
        const input = { kind: "text", title: "期限", text: "三年" } as const;
        const a = await index("A", input);
        const b = await store.nativeTransaction((db) =>
            stageSource(db, owner, "B", { kind: "reuse", title: "期限", reuse: a }, 1),
        );
        const current = await index("B", { ...input, text: "四年", replace: b });
        await store.nativeTransaction((db) => {
            const { token } = sourceImpact(db, owner, a);
            const pending = stageSource(db, owner, "B", {
                ...input, text: "五年", replace: current,
            }, 3);
            expect(() => sourceImpact(db, owner, a)).toThrow("待索引版本");
            expect(() => deleteOriginal(db, owner, "A", a, token)).toThrow("待索引版本");
            discardPending(db, owner, "B", pending);
            deleteOriginal(db, owner, "A", a, token);
            expect(listSources(db, owner, "B").items[0]?.current?.versionId).toBe(current.versionId);
        });
    }));
test("跨空间复用按正文去重，固定快照另存不跟随当前版本", () =>
    fixture(async ({ store, index }) => {
        const input = { kind: "text", title: "期限", text: "有效期三年" } as const;
        const a = await index("A", input);
        const b = await index("B", input);
        const next = await index("A", { ...input, text: "有效期五年", replace: a });
        await store.nativeTransaction((db) => {
            expect(() => stageSource(db, owner, "A", {
                kind: "reuse", title: "另一份", reuse: b, separate: true,
            }, 1)).toThrow("相同内容");
            db.prepare("INSERT INTO ai_conversations(id,user_id,title,space_id,created_at,updated_at) VALUES('c',?,'期限','A',1,1)").run(owner);
            db.prepare("INSERT INTO ai_messages(id,conversation_id,role,content,context_json,created_at) VALUES('answer','c','assistant','旧条款为三年',?,1)")
                .run(JSON.stringify({ references: [{
                    type: "source", policy: "snapshot", id: a.sourceId,
                    versionId: a.versionId, version: 1, revision: a.revision,
                }] }));
            const save = () => stageSource(db, owner, "A", {
                kind: "answer", title: "旧条款", messageId: "answer", confirmed: true,
            }, 2);
            const saved = save();
            discardPending(db, owner, "A", saved);
            unlinkSource(db, owner, "A", a.sourceId, next.revision, null);
            expect(save).toThrow("回答不存在");
        });
    }));

test("严格证据核对忽略普通 E 标签，但拒绝越界编号和缺失引文", () =>
    fixture(async ({ store, index }) => {
        const source = await index("A", { kind: "text", title: "期限", text: "适用地区为欧盟，期限三年" });
        await store.nativeTransaction((db) => {
            const scope = freezeSources(db, owner, "A", [source]);
            const evidence = selectEvidence(db, scope, "期限", "full", 2000);
            const verify = (content: string) => verifyEvidence(content, evidence.chunks, {
                mode: "strict", reading: evidence.reading, coverage: evidence.coverage,
                retrieved: evidence.anchors, citations: [], memories: [], references: [],
                historyIds: [], recipient: "test", model: "test", estimatedTokens: 0,
                capacity: null, reservedTokens: 0, expectedCalls: 1,
            });
            const valid = "[Example] 适用地区 [EU]，期限三年 [E1]「三年」";
            expect(verify(valid)).toBe(valid);
            for (const bad of ["[E999]「三年」", "[E1]"])
                expect(verify(valid + bad)).toContain("无法核对的引文");
        });
    }));

test("source: folder is a candidate, not a grant; lock immediately blocks old scopes", () =>
    fixture(async ({ store, index }) => {
        await store.nativeTransaction((db) => {
            db.prepare(
                "INSERT INTO document_notebooks(id,user_id,name,created_at,updated_at) VALUES(?,?,?,1,1)",
            ).run("n", owner, "文档");
            db.prepare(
                "INSERT INTO documents(id,user_id,notebook_id,title,current_body,created_at,updated_at) VALUES(?,?,?,?,?,1,1)",
            ).run("d", owner, "n", "规则", "允许通行");
            expect(candidates(db, owner).documents[0]).toMatchObject({
                folderId: "n",
                documentVersion: 1,
            });
            expect(listSources(db, owner, "A").items).toEqual([]);
            const pending = stageSource(db, owner, "A", {
                kind: "document", title: "规则", documentId: "d", documentVersion: 1,
            }, 1);
            for (const change of ["is_locked=1", "is_locked=0, deleted_at=2"]) {
                db.exec(`UPDATE documents SET ${change} WHERE id='d'`);
                expect(listSources(db, owner, "A").items[0]).toMatchObject({
                    title: "资料不可用", current: null,
                    pending: { versionId: pending.versionId },
                });
            }
            db.exec("UPDATE documents SET deleted_at=NULL WHERE id='d'");
            discardPending(db, owner, "A", pending);
        });
        const previous = await index("A", {
            kind: "text",
            title: "旧规则",
            text: "历史正文",
        });
        const a = await index("A", {
            replace: previous,
            kind: "document",
            documentId: "d",
            documentVersion: 1,
            title: "规则",
            text: "伪造",
        });
        await store.nativeTransaction((db) => {
            const scope = freezeSources(db, owner, "A", [a]);
            expect(searchSources(db, scope, "通行")[0].text).toBe("允许通行");
            db.exec(`UPDATE documents SET is_locked=1 WHERE id='d'`);
            expect(() => guardSources(db, scope)).toThrow("锁定");
            expect(
                listSources(db, owner, "A").items[0].current?.available,
            ).toBe(false);
            expect(candidates(db, owner).documents).toEqual([]);
            const readable = availableVersions(db, owner);
            expect(readable).toMatchObject([{
                versionId: previous.versionId,
                revision: a.revision,
                current: false,
                title: "旧规则",
            }]);
            const history = freezeSources(db, owner, "A", readable);
            expect(readSourceBatch(db, history, previous.versionId)[0].text)
                .toBe("历史正文");
        });
    }));

test("source: verified AI answer remains marked; image holder survives conversation deletion, not last unlink", () =>
    fixture(async ({ store, index }) => {
        const blobs = new AiBlobStore(":memory:");
        bindSourceBlobs(store, () => blobs);
        const saved = await withStagedAsset(
            store,
            blobs,
            PNG_1X1_BYTES,
            "image/png",
            (asset) =>
                store.nativeTransaction((db) => {
                    db.prepare(
                        `INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('chat',?,'测试',1,1)`,
                    ).run(owner);
                    db.exec(
                        `INSERT INTO ai_messages(id,conversation_id,role,content,model_id,status,created_at,context_json) VALUES('m','chat','assistant','费用为 20','model','complete',1,'{"mode":"strict","verification":"pending"}')`,
                    );
                    expect(() =>
                        stageSource(
                            db,
                            owner,
                            "A",
                            {
                                title: "总结",
                                kind: "answer",
                                messageId: "m",
                                confirmed: true,
                            },
                            1,
                        ),
                    ).toThrow("核验");
                    db.exec(
                        `UPDATE ai_messages SET context_json='{"mode":"normal"}' WHERE id='m'`,
                    );
                    insertAsset(db, owner, asset, {
                        kind: "image",
                        id: "pic",
                        conversationId: "chat",
                    });
                    db.prepare(
                        `INSERT INTO ai_images(id,user_id,conversation_id,message_id,task_id,position,asset_id,model_pk,model_id,provider_name,size,prompt,bytes,mime_type,created_at) VALUES('pic',?,'chat','m','task',0,?,'pk','model','provider','1x1','绘图',?,'image/png',1)`,
                    ).run(owner, asset.id, asset.size);
                    const selection = saveImageSource(
                        db,
                        owner,
                        "A",
                        "图.png",
                        asset.id,
                        { kind: "image", id: "pic", conversationId: "chat" },
                        2,
                    );
                    return { selection, asset };
                }),
        );
        const answer = await index("A", {
            kind: "answer",
            title: "总结",
            messageId: "m",
            confirmed: true,
        });
        await store.nativeTransaction((db) => {
            db.exec(`DELETE FROM ai_conversations WHERE id='chat'`);
            const scope = freezeSources(db, owner, "A", [
                answer,
                saved.selection,
            ]);
            expect(searchSources(db, scope, "费用")[0]).toMatchObject({
                generated: true,
                text: "费用为 20",
            });
            expect(scope.versions[1]).toMatchObject({
                chunks: 0,
                kind: "image",
            });
        });
        const holder = {
            kind: "source" as const,
            id: saved.selection.versionId,
        };
        expect(
            (await readAiAsset(store, blobs, owner, saved.asset.id, holder))
                ?.bytes,
        ).toEqual(PNG_1X1_BYTES);
        expect(
            await readAiAsset(
                store,
                blobs,
                ADMIN_USER.id,
                saved.asset.id,
                holder,
            ),
        ).toBeNull();
        await store.nativeTransaction((db) =>
            releaseSpaceSources(db, owner, "A"),
        );
        expect(
            await readAiAsset(store, blobs, owner, saved.asset.id, holder),
        ).toBeNull();
    }));

test("source: rejects spoofed file formats and UTF-8 extraction mismatch", async () => {
    for (const name of ["fake.docx", "fake.pdf", "x.txt"])
        await expect(
            validateOriginal(new File(["actual"], name), {
                kind: "file",
                title: name,
                text: "forged",
            }),
        ).rejects.toThrow("格式");
});

test("source: re-extracts the original in isolation, rejecting altered excerpts and header-only files", async () => {
    const file = new File(["{\\rtf1\\ansi Original}"], "contract.rtf");
    initSync({ module: readFileSync(new URL(import.meta.resolve("@firecrawl/anydoc-wasm/anydoc_wasm_bg.wasm"))) });
    const text = toMarkdownBytes(new Uint8Array(await file.arrayBuffer()), "rtf");
    expect(text.trim()).toBe("Original");
    const input = { kind: "file" as const, title: file.name, text };
    await expect(validateOriginal(file, input)).resolves.toMatchObject({
        mime: "application/octet-stream",
    });
    await expect(validateOriginal(file, { ...input, text: "Forged" })).rejects.toThrow("不一致");
    for (const invalid of [
        new File(["%PDF-1.5\n"], "fake.pdf"),
        new File(["PK\x03\x04"], "fake.docx"),
    ]) await expect(validateOriginal(invalid, input)).rejects.toThrow("格式");
});

test("source: disk originals require a regular file with matching length", async () => {
    const dir = await mkdtemp(join(tmpdir(), "source-check-"));
    try {
        const store = new AiBlobStore(dir);
        const ref = await store.write("asset", PNG_1X1_BYTES);
        expect(store.hasBytes(ref, PNG_1X1_BYTES.byteLength)).toBe(true);
        await store.write("asset", PNG_1X1_BYTES.subarray(0, 1));
        expect(store.hasBytes(ref, PNG_1X1_BYTES.byteLength)).toBe(false);
        await store.remove(ref);
        expect(store.hasBytes(ref, 1)).toBe(false);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("另存回答为资料时追溯比较回答的文档权限", () =>
    fixture(async ({ store }) => {
        await store.nativeTransaction((db) => {
            db.prepare("INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('chat',?,'对话',1,1)").run(owner);
            db.prepare("INSERT INTO documents(id,user_id,title,current_body,created_at,updated_at) VALUES('doc',?,'来源','原文',1,1)").run(owner);
            db.exec(`INSERT INTO ai_messages(id,conversation_id,role,content,context_json,created_at) VALUES
                ('a','chat','assistant','分析','{"references":[{"type":"document","id":"doc","version":1}]}',1),
                ('b','chat','assistant','比较','{"references":[{"type":"message","id":"a","conversationId":"chat"}]}',2)`);
            const save = () => stageSource(db, owner, "A", {
                title: "比较", kind: "answer", messageId: "b", confirmed: true,
            }, 3);
            db.exec("UPDATE documents SET is_locked=1 WHERE id='doc'");
            expect(save).toThrow("回答不存在");
            expect(listSources(db, owner, "A").items).toEqual([]);
            db.exec("UPDATE documents SET is_locked=0 WHERE id='doc'");
            expect(save().versionId).toBeTruthy();
        });
    }));
