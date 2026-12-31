import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
} from "../../db/migration-test-helpers.ts";
import { test, expect } from "vitest";
import { buildReferencedNotesMessage } from "@shared/ai/referenced-notes.ts";
import type { HistoryQuery } from "@shared/ai/search.ts";
import {
    withAiTestStore,
    TEST_USER,
    ADMIN_USER,
    SECOND_USER,
} from "./test-helpers.ts";
import { candidates } from "./source-service.ts";
import { historyFacets, searchHistory, rebuildHistoryIndex } from "./search-service.ts";

const owner = TEST_USER.id;

test("0072 保留删除时可证的独立来源，不推断旧记录或泄露他人服务商", () =>
    withMigrationStore(72, async ({ store, rest }) => {
        await seedRawUsers(store, [owner, SECOND_USER.id]);
        await store.nativeTransaction((db) => db.exec(`
            INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('c','${owner}','历史',1,1);
            INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,created_at,updated_at) VALUES
                ('p1','${owner}','user','个人','url','secret',1,1),
                ('p2',NULL,'system','共享','url','secret',1,1),
                ('private','${SECOND_USER.id}','user','他人','url','secret',1,1);
            INSERT INTO ai_models(id,provider_id,model_id,display_name,updated_at)
                SELECT id,id,'same','同名',1 FROM ai_providers;
            INSERT INTO ai_messages(id,conversation_id,role,content,model_id,provider_id,created_at)
                SELECT id,'c','assistant','答案','same',id,1 FROM ai_providers;
            INSERT INTO ai_messages(id,conversation_id,role,content,model_id,created_at)
                VALUES('legacy','c','assistant','旧答案','same',1);
        `));
        await applyMigrations(store, rest);
        const before = await historyFacets(store, owner);
        expect(before.models.map((m) => m.label).sort()).toEqual(["same · 历史来源未知", "同名 · 个人", "同名 · 共享"]);
        expect((await searchHistory(store, owner, { modelId: "same", providerId: "private" })).total).toBe(0);
        await store.nativeTransaction((db) => db.exec("DELETE FROM ai_providers"));
        expect(await historyFacets(store, owner)).toEqual(before);
        for (const providerId of ["p1", "p2", null]) {
            const page = await searchHistory(store, owner, { modelId: "same", providerId });
            expect(page.items.map((hit) => hit.messageId).sort()).toEqual(providerId ? [providerId] : ["legacy", "private"]);
        }
        await store.nativeTransaction((db) => {
            db.exec("DELETE FROM ai_conversations");
            expect(db.prepare("SELECT * FROM ai_history_origins").all()).toEqual([]);
            expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        });
    }));

test("重建索引和附件候选沿用安全投影而非旧协议标题或消息原文", () =>
    withAiTestStore(async (store) => {
        const legacy = buildReferencedNotesMessage(
            [{ title: "机密合同", body: "秘密工资", rawBody: "秘密工资" }],
            "敏感原文",
        );
        await store.nativeTransaction((db) => {
            db.prepare("INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('c',?,?,1,1)")
                .run(owner, legacy.slice(0, 32));
            db.prepare("INSERT INTO ai_messages(id,conversation_id,role,content,projection,parts_json,created_at) VALUES('q','c','user',?,'公开问题',?,1)")
                .run(legacy, JSON.stringify([{ type: "attachment", name: "合同", data: "条款" }]));
            expect(candidates(db, owner).attachments[0].conversation).toBe("公开问题");
        });
        const check = async () => {
            for (const query of ["机密合同", "敏感原文"])
                expect((await searchHistory(store, owner, { query })).total).toBe(0);
            expect((await searchHistory(store, owner, { query: "公开问题" })).total).toBe(2);
        };
        await check();
        await rebuildHistoryIndex(store, owner);
        await check();
    }));

test("旧协议隔离，跨分支中文、编号、通配符字面匹配；管理员和其他账户均不可见", () =>
    withAiTestStore(async (store) => {
        const legacy = buildReferencedNotesMessage(
            [{ title: "机密合同", body: "秘密工资", rawBody: "秘密工资" }],
            "进口流程怎么走",
        );
        await store.nativeTransaction((db) => {
            db.prepare(
                "INSERT INTO ai_conversations (id,user_id,title,active_leaf_message_id,created_at,updated_at) VALUES(?,?,?,?,1,1)",
            ).run("c", owner, legacy.slice(0, 32), "active");
            const add = db.prepare(
                "INSERT INTO ai_messages(id,conversation_id,role,content,created_at,parent_message_id) VALUES(?,'c',?,?,?,?)",
            );
            add.run("q", "user", legacy, 1, null);
            add.run(
                "other",
                "assistant",
                '<think><think>内</think>秘密工资</think>进口 A-123_%，进口 "AND"',
                2,
                "q",
            );
            add.run(
                "active",
                "assistant",
                "<tool_result>秘密工资</tool_result>完成",
                3,
                "q",
            );
            add.run("internal", "system", "系统秘密工资", 4, null);
            add.run(
                "mixed",
                "user",
                "<referenced_notes>\n[引用笔记 1] 秘密工资",
                5,
                null,
            );
            add.run(
                "discussion",
                "user",
                "这是在讨论 <referenced_notes> 协议",
                6,
                null,
            );
        });
        const find = (query: string) => searchHistory(store, owner, { query });
        for (const query of ["机密", "秘密", "秘密工资", "<think>", "引用笔记"])
            expect((await find(query)).total).toBe(0);
        expect((await find("<referenced_notes>")).total).toBe(1);
        expect((await find("进口")).total).toBe(3);
        for (const query of ["a-123_%", "_%", '"AND"']) {
            const page = await find(query);
            expect(page.total).toBe(1);
            expect(page.items[0]).toMatchObject({
                messageId: "other",
                branchAnchor: "other",
                title: "进口流程怎么走",
            });
            expect(page.items[0].snippet).not.toContain("秘密");
        }
        for (const user of [SECOND_USER, ADMIN_USER])
            expect(
                (await searchHistory(store, user.id, { query: "进口" })).total,
            ).toBe(0);
        await rebuildHistoryIndex(store, owner);
        expect((await find("进口")).total).toBe(3);
        expect(
            await store.nativeTransaction((db) =>
                db
                    .prepare(
                        "SELECT title,active_leaf_message_id FROM ai_conversations WHERE id='c'",
                    )
                    .get(),
            ),
        ).toMatchObject({
            title: legacy.slice(0, 32),
            active_leaf_message_id: "active",
        });
    }));

test("即时追加、编辑、归档、删除恢复、转临时及硬删除同步可见；过滤与键集快照隔离", () =>
    withAiTestStore(async (store) => {
        const exec = (sql: string) =>
            store.nativeTransaction((db) => db.exec(sql));
        await exec(`INSERT INTO documents(id,user_id,title,current_body,created_at,updated_at) VALUES('d','${owner}','需求','正文',1,1);
    INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES('s','${owner}','项目',1,1);
    INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at,space_id,favorite_at,pinned_at,closed_at) VALUES('c','${owner}','需求',1,1,'s',5,5,5);
    INSERT INTO ai_messages(id,conversation_id,role,content,projection,created_at,model_id,favorite_at,context_json,parts_json) VALUES
    ('a','c','assistant','交接流程','交接流程',10,'test',5,'{"references":[{"type":"document","id":"d"}]}','[{"type":"attachment","name":"隐私"}]'),
    ('b','c','user','交接流程','交接流程',10,NULL,NULL,NULL,NULL),('c','c','user','交接流程','交接流程',10,NULL,NULL,NULL,NULL)`);
        const find = (q: HistoryQuery = {}) =>
            searchHistory(store, owner, { query: "交接流程", ...q });
        const filters: HistoryQuery = {
            role: "assistant",
            spaceId: "s",
            modelId: "test",
            view: "favorite",
            from: 10,
            to: 11,
            hasAttachment: true,
            hasDocument: true,
            documentId: "d",
        };
        expect((await find(filters)).items).toMatchObject([
            { messageId: "a", spaceName: "项目" },
        ]);
        for (const extra of [
            { from: 11 },
            { to: 10 },
            { hasAttachment: false },
            { documentId: "x" },
            { modelId: "none" },
        ])
            expect((await find({ ...filters, ...extra })).total).toBe(0);
        await expect(
            searchHistory(store, ADMIN_USER.id, filters),
        ).rejects.toMatchObject({ statusCode: 404 });
        expect((await find({ query: "隐私" })).total).toBe(0);
        expect((await find({ query: "", view: "favorite" })).total).toBe(2);
        expect((await find({ view: "closed" })).total).toBe(3);
        const first = await find({ limit: 2, view: "pinned" });
        const cursor = first.nextCursor!;
        await exec(
            `INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES('late','c','user','交接流程',5)`,
        );
        await expect(
            find({
                limit: 2,
                view: "pinned",
                cursor: cursor.replace(/:\d+$/, ":0"),
            }),
        ).rejects.toMatchObject({ statusCode: 400 });
        const next = await find({ limit: 2, view: "pinned", cursor });
        expect(
            [...first.items, ...next.items].map((hit) => hit.messageId),
        ).toEqual(["c", "b", "a"]);
        expect(next.total).toBe(3);
        expect(next.nextCursor).toBeNull();
        await expect(find({ limit: 2, cursor })).rejects.toMatchObject({
            statusCode: 400,
        });
        await exec(
            `UPDATE ai_conversations SET archived_at=8; UPDATE ai_messages SET content='修订版',projection='修订版' WHERE id='a';`,
        );
        expect((await find({ view: "recent" })).total).toBe(0);
        expect((await find({ view: "archived" })).total).toBe(3);
        for (const [hide, show] of [
            ["deleted_at=9", "deleted_at=NULL"],
            ["history_enabled=0,space_id=NULL", "history_enabled=1"],
        ]) {
            await exec(`UPDATE ai_conversations SET ${hide}`);
            expect((await find({ query: "" })).total).toBe(0);
            expect(
                await store.nativeTransaction((db) =>
                    db
                        .prepare(
                            `SELECT count(*) AS n FROM ai_search_fts WHERE ai_search_fts MATCH '交接流程'`,
                        )
                        .get(),
                ),
            ).toMatchObject({ n: 0 });
            await exec(`UPDATE ai_conversations SET ${show}`);
            expect((await find()).total).toBe(3);
        }
        await exec(`DELETE FROM ai_messages WHERE id='a'`);
        expect((await find({ query: "修订版" })).total).toBe(0);
        await exec(`DELETE FROM ai_conversations WHERE id='c'`);
        expect((await find()).total).toBe(0);
    }));

test("升级从真实旧表排队，仅对当前账户可见历史建立投影", () =>
    withMigrationStore(62, async ({ store, rest }) => {
        await seedRawUsers(store, [owner, SECOND_USER.id]);
        await store.nativeTransaction((db) =>
            db.exec(`
    INSERT INTO ai_conversations(id,user_id,title,history_enabled,deleted_at,created_at,updated_at) VALUES
    ('own','${owner}','历史',1,NULL,1,1),('temporary','${owner}','临时',0,NULL,1,1),('trash','${owner}','回收',1,20,1,1),('theirs','${SECOND_USER.id}','其他',1,NULL,1,1);
    INSERT INTO ai_messages(id,conversation_id,role,content,created_at) SELECT id,id,'assistant','<think>隐藏数据</think>历史迁移测试',2 FROM ai_conversations;`),
        );
        await applyMigrations(store, rest);
        const result = await searchHistory(store, owner, { query: "迁移测试" });
        expect(result.total).toBe(1);
        expect(result.items[0]).toMatchObject({
            messageId: "own",
            snippet: "历史迁移测试",
        });
        expect(
            (await searchHistory(store, owner, { query: "隐藏" })).total,
        ).toBe(0);
        expect(
            await store.nativeTransaction((db) =>
                db
                    .prepare(
                        "SELECT DISTINCT conversation_id FROM ai_search_entries WHERE body IS NOT NULL",
                    )
                    .all(),
            ),
        ).toEqual([{ conversation_id: "own" }]);
    }));

test("分页回填让出写队列，撤销历史后旧批次不能重新发布", () =>
    withAiTestStore(async (store) => {
        await store.nativeTransaction((db) =>
            db.exec(`INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('revoked','${owner}','撤销',1,1);
    WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<300)
    INSERT INTO ai_messages(id,conversation_id,role,content,created_at) SELECT 'msg-'||n,'revoked','user','旧批次',n FROM seq;`),
        );
        const pending = searchHistory(store, owner, { query: "旧批次" });
        await store.nativeTransaction((db) =>
            db.exec(
                "UPDATE ai_conversations SET history_enabled=0 WHERE id='revoked'",
            ),
        );
        expect((await pending).total).toBe(0);
        expect(
            await store.nativeTransaction((db) =>
                db
                    .prepare(
                        "SELECT count(*) n FROM ai_search_fts WHERE ai_search_fts MATCH '旧批次'",
                    )
                    .get(),
            ),
        ).toMatchObject({ n: 0 });
    }));

test("连续汉字不能拆成分散的三元组，非 ASCII 字母仍区分大小写", () =>
    withAiTestStore(async (store) => {
        await store.nativeTransaction((db) => {
            db.prepare(
                "INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('c',?,'标题',1,1)",
            ).run(owner);
            db.exec(`INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES
                ('exact','c','user','进口货物 ÉAB',1),
                ('split','c','assistant','进口货、口货物 éAB',2)`);
        });
        for (const query of ["进口货物", "Éab", "É"]) {
            const result = await searchHistory(store, owner, { query });
            expect(result.total).toBe(1);
            expect(result.items[0].messageId).toBe("exact");
        }
    }));

test("名称筛选区分同名服务商和文件夹，保留下架历史并排除撤权对象", () =>
    withAiTestStore(async (store) => {
        await store.nativeTransaction((db) => {
            for (const n of [1, 2]) {
                db.prepare("INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,created_at,updated_at) VALUES(?,?,'user',?,'https://example.org','unused',1,1)").run("p"+n, owner, "服务"+n);
                db.prepare("INSERT INTO ai_models(id,provider_id,model_id,display_name,enabled,updated_at) VALUES(?,?,'same','同名',0,1)").run("m"+n, "p"+n);
                db.prepare("INSERT INTO document_notebooks(id,user_id,name,created_at,updated_at) VALUES(?,?,?,1,1)").run("n"+n, owner, "目录"+n);
                db.prepare("INSERT INTO documents(id,user_id,notebook_id,title,current_body,created_at,updated_at) VALUES(?,?,?,'同名','正文',1,1)").run("d"+n, owner, "n"+n);
                db.prepare("INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES(?,?,'历史',1,1)").run("c"+n, owner);
                db.prepare("INSERT INTO ai_messages(id,conversation_id,role,content,model_id,provider_id,context_json,parts_json,created_at) VALUES(?,?,'assistant','答案','same',?,?,?,1)").run("a"+n,"c"+n,"p"+n,
                    n === 1 ? JSON.stringify({ references: [{ type: "document", id: "d1" }] }) : null,
                    n === 2 ? JSON.stringify([{ type: "sources", sources: [{ type: "document", documentId: "d2" }] }]) : null);
            }
        });
        const empty = { documents: [], models: [] };
        expect(await historyFacets(store, ADMIN_USER.id)).toEqual(empty);
        expect(await historyFacets(store, owner, "missing")).toEqual(empty);
        const facets = await historyFacets(store, owner);
        expect(facets.models.map((m) => m.label)).toEqual(["同名 · 服务1", "同名 · 服务2"]);
        expect(facets.documents.map((d) => d.label)).toEqual(["同名 · 目录1", "同名 · 目录2"]);
        for (const q of [{ modelId: "same", providerId: "p2" }, { documentId: "d2" }])
            expect((await searchHistory(store, owner, q)).items.map((h) => h.messageId)).toEqual(["a2"]);
        await store.nativeTransaction((db) => db.exec("UPDATE documents SET is_locked=1 WHERE id='d2'; UPDATE ai_conversations SET history_enabled=0 WHERE id='c1'"));
        expect(await historyFacets(store, owner)).toEqual({ models: [facets.models[1]], documents: [] });
        expect((await searchHistory(store, owner, { documentId: "d2" })).total).toBe(0);
        await store.nativeTransaction((db) => db.exec("UPDATE ai_conversations SET deleted_at=3 WHERE id='c2'"));
        expect(await historyFacets(store, owner)).toEqual(empty);
    }));
