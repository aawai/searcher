import { expect, test } from "vitest";
import { collectAiAssets } from "./ai-asset-cleanup.ts";
import { AiBlobStore } from "../internal/storage/binary-asset-store.ts";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

test("0066 protects pre-existing missing and legacy references through last-hold release", () =>
    withMigrationStore(66, async ({ store, target }) => {
        await seedRawUsers(store, ["owner"]);
        const files = new AiBlobStore(":memory:");
        const bytes = new Uint8Array([1, 2, 3]);
        await withNative(store, (db) => db.exec(`
            INSERT INTO ai_blobs(id,user_id,mime_type,storage_ref,size,created_at) VALUES
                ('missing','owner','image/png','fs:missing.bin',3,1),
                ('legacy','owner','image/png','fs:legacy.bin',3,1),
                ('pending','owner','image/png','fs:pending.bin',3,1),
                ('private','owner','image/png','fs:private.bin',3,1);
            DELETE FROM ai_asset_holds WHERE asset_id='pending';
            UPDATE ai_blobs SET state='missing' WHERE id='missing';
            UPDATE ai_blobs SET state='ready',sha256=hex(zeroblob(32)) WHERE id='private';
        `));
        await applyMigrations(store, [target]);
        for (const name of ["missing", "legacy", "pending", "private"]) await files.write(name, bytes);
        await withNative(store, (db) => db.exec("DELETE FROM ai_asset_holds"));
        await collectAiAssets(store, files);
        expect(await files.listFiles()).toEqual(["legacy.bin", "missing.bin", "pending.bin"]);
    }));

test("旧账单申报、未核验文件与残留推理投影在升级后不再作为可信数据", () =>
    withMigrationStore(65, async ({ store, target }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, (db) =>
            db.exec(`
            INSERT INTO ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                VALUES('task','owner','hash','chat','provider','model','{}',1,'succeeded',1,1);
            INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,images,prepared_at,cost_micros,evidence,over_limit)
                VALUES('manual','task','owner',1,'provider','model','settled','USD',0,1,100,'用户对账',1),
                      ('provider','task','owner',2,'provider','model','settled','USD',0,1,450,NULL,0);
            INSERT INTO ai_source_versions(id,user_id,title,kind,digest,size,characters,gaps,extractor,created_at,staging)
                VALUES('file','owner','原件','file','abc',50,2,'[]','markdown-v1',1,'片段'),
                      ('text','owner','粘贴','text','def',6,2,'[]','markdown-v1',1,'片段');
            INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('c','owner','标题',1,1);
            INSERT INTO ai_messages(id,conversation_id,role,content,projection,created_at)
                VALUES('a','c','assistant','<think>私密信息</think>正文','私密信息正文',1),
                      ('u','c','user','1 < 2','1 < 2',2);
        `),
        );
        await applyMigrations(store, [target]);
        await withNative(store, (db) => {
            expect(
                db
                    .prepare(
                        "SELECT cost_micros,personal_cost_micros,over_limit FROM ai_task_attempts ORDER BY ordinal",
                    )
                    .all(),
            ).toEqual([
                { cost_micros: null, personal_cost_micros: 100, over_limit: 1 },
                { cost_micros: 450, personal_cost_micros: null, over_limit: 0 },
            ]);
            expect(
                db
                    .prepare(
                        "SELECT size,extractor FROM ai_source_versions ORDER BY id",
                    )
                    .all(),
            ).toEqual([
                { size: 56, extractor: "legacy-file" },
                { size: 6, extractor: "markdown-v1" },
            ]);
            expect(
                db
                    .prepare(
                        "SELECT m.content,m.projection,e.body FROM ai_messages m JOIN ai_search_entries e ON e.message_id=m.id ORDER BY m.id",
                    )
                    .all(),
            ).toEqual([
                {
                    content: "<think>私密信息</think>正文",
                    projection: null,
                    body: null,
                },
                { content: "1 < 2", projection: "1 < 2", body: "1 < 2" },
            ]);
        });
    }));
