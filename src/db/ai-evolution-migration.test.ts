import { expect, test } from "vitest";
import {
    withMigrationStore,
    seedRawUsers,
    withNative,
    applyMigrations,
} from "./migration-test-helpers.ts";
import { readAiAssetMeta } from "../features/ai/asset-service.ts";
import { rebuildHistoryIndex } from "../features/ai/search-service.ts";

test("0062 从有数据的双账户库升级：原树、协议原文、临时租约和旧文件归属不变，检索只重建可见问题", () =>
    withMigrationStore(62, async ({ store, rest }) => {
        await seedRawUsers(store, ["u1", "u2"]);
        const raw =
            "<referenced_notes>\n[引用笔记 1] 报价\n隐私 WN-991\n</referenced_notes>\n\n保修几年？";
        await withNative(store, (db) => {
            db.exec(`INSERT INTO ai_conversations(id,user_id,title,active_leaf_message_id,history_enabled,created_at,updated_at) VALUES('old','u1','旧标题','a',1,1,1),('temp','u2','临时','b',0,1,1);
        INSERT INTO ai_temporary_leases(id,conversation_id,user_id,expires_at) VALUES('held','temp','u2',9000000000000);
        INSERT INTO ai_blobs(id,user_id,conversation_id,mime_type,data,size,created_at) VALUES('file','u1','old','image/png','YQ==',1,1);`);
            db.prepare(
                `INSERT INTO ai_messages(id,conversation_id,role,content,parent_message_id,created_at) VALUES('q','old','user',?,NULL,1),('a','old','assistant','五年','q',2),('sibling','old','assistant','三年','q',3),('b','temp','user','不应可查',NULL,1)`,
            ).run(raw);
        });
        await applyMigrations(store, rest);
        await rebuildHistoryIndex(store, "u1");
        await rebuildHistoryIndex(store, "u2");
        await withNative(store, (db) => {
            expect(db.prepare("pragma foreign_key_check").all()).toEqual([]);
            expect(
                db
                    .prepare(
                        "select active_leaf_message_id,branch_revision,space_id from ai_conversations where id='old'",
                    )
                    .get(),
            ).toEqual({
                active_leaf_message_id: "a",
                branch_revision: 0,
                space_id: null,
            });
            expect(
                db
                    .prepare(
                        "select count(*) n from ai_messages where parent_message_id='q'",
                    )
                    .get()?.n,
            ).toBe(2);
            expect(
                db.prepare("select content from ai_messages where id='q'").get()
                    ?.content,
            ).toBe(raw);
            expect(
                db
                    .prepare(
                        "select body from ai_search_entries where message_id='q'",
                    )
                    .get()?.body,
            ).toBe("保修几年？");
            expect(
                db
                    .prepare(
                        "select 1 from ai_search_entries where conversation_id='temp'",
                    )
                    .get(),
            ).toBeUndefined();
            expect(
                db
                    .prepare(
                        "select user_id from ai_temporary_leases where id='held'",
                    )
                    .get()?.user_id,
            ).toBe("u2");
            expect(() =>
                db.exec(
                    "update ai_conversations set space_id='bad' where id='temp'",
                ),
            ).toThrow();
        });
        expect(await readAiAssetMeta(store, "u1", "file")).toMatchObject({
            data: "YQ==",
        });
        expect(await readAiAssetMeta(store, "u2", "file")).toBeFalsy();
    }));
