import { expect, test } from "vitest";
import { applyMigrations, seedRawUsers, withMigrationStore, withNative } from "./migration-test-helpers.ts";

test("0073 recovers only empty assistant image replies bound to the same owner and conversation", () =>
    withMigrationStore(73, async ({ store, target }) => {
        await seedRawUsers(store, ["owner", "other"]);
        await withNative(store, (db) => db.exec(`
            INSERT INTO ai_conversations(id,user_id,title,history_enabled,revision,created_at,updated_at) VALUES
                ('saved','owner','saved',1,5,1,1),('temporary','owner','temporary',0,7,1,1);
            INSERT INTO ai_tasks(id,user_id,conversation_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at) VALUES
                ('generated','owner','saved','1','image-generation','p','m','{}',1,'partial',1,1),
                ('edited','owner','temporary','2','image-editing','p','m','{}',1,'succeeded',1,1),
                ('chat','owner','saved','3','chat','p','m','{}',1,'succeeded',1,1),
                ('foreign','other','saved','4','image-generation','p','m','{}',1,'succeeded',1,1),
                ('different','owner','temporary','5','image-generation','p','m','{}',1,'succeeded',1,1),
                ('existing','owner','saved','6','image-generation','p','m','{}',1,'succeeded',1,1),
                ('expired','owner',NULL,'7','','','','{}',0,'succeeded',1,1),
                ('billing','owner',NULL,'8','image-editing','','','{}',0,'partial',1,1),
                ('expired-chat','owner',NULL,'9','','','','{}',0,'succeeded',1,1),
                ('other-receipt','owner',NULL,'10','','','','{}',0,'succeeded',1,1),
                ('other-task','other',NULL,'11','','','','{}',0,'succeeded',1,1);
            INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,images,purpose,prepared_at) VALUES
                ('r1','expired','owner',1,'p','m','settled','CNY',1,'image-generation',1),
                ('r2','billing','owner',1,'p','m','settled','CNY',1,'image-editing',1),
                ('r3','expired-chat','owner',1,'p','m','settled','CNY',0,'chat',1),
                ('r4','other-receipt','other',1,'p','m','settled','CNY',1,'image-generation',1),
                ('r5','other-task','other',1,'p','m','settled','CNY',1,'image-editing',1);
            INSERT INTO ai_messages(id,conversation_id,role,content,parts_json,created_at) VALUES
                ('expired','saved','assistant','old','[]',1),
                ('billing','saved','assistant','old','[]',1),
                ('expired-chat','saved','assistant','图片已删除','[]',1),
                ('other-receipt','saved','assistant','old','[]',1),
                ('other-task','saved','assistant','old','[]',1),
                ('generated','saved','assistant','old','[]',1),
                ('edited','temporary','assistant','old','[]',1),
                ('chat','saved','assistant','图片已删除','[]',2),
                ('foreign','saved','assistant','old','[]',3),
                ('different','saved','assistant','old','[]',4),
                ('existing','saved','assistant','old','[{"type":"text","text":"keep"}]',5);
        `));
        await applyMigrations(store, [target]);
        await withNative(store, (db) => {
            const rows = db.prepare("SELECT id,parts_json FROM ai_messages").all();
            expect(Object.fromEntries(rows.map(r => [r.id, JSON.parse(String(r.parts_json))]))).toEqual({
                generated: [{ type: "image-deleted" }], edited: [{ type: "image-deleted" }],
                expired: [{ type: "image-deleted" }], billing: [{ type: "image-deleted" }],
                "expired-chat": [], "other-receipt": [], "other-task": [],
                chat: [], foreign: [], different: [], existing: [{ type: "text", text: "keep" }],
            });
            expect(db.prepare("SELECT revision FROM ai_conversations ORDER BY id").all()).toEqual([{ revision: 5 }, { revision: 7 }]);
            expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        });
    }));


test("0073 recognizes pre-0069 redacted images only with a matching receipt and deletion notice", () =>
    withMigrationStore(69, async ({ store, rest }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, (db) => db.exec(`
            INSERT INTO ai_conversations(id,user_id,title,history_enabled,revision,created_at,updated_at)
                VALUES ('saved','owner','saved',1,5,1,1);
            INSERT INTO ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at) VALUES
                ('expired','owner','1','','','','{}',0,'succeeded',1,1),
                ('no-image','owner','2','','','','{}',0,'succeeded',1,1),
                ('other-text','owner','3','','','','{}',0,'succeeded',1,1);
            INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,images,prepared_at) VALUES
                ('r1','expired','owner',1,'p','m','settled','CNY',1,1),
                ('r2','no-image','owner',1,'p','m','settled','CNY',0,1),
                ('r3','other-text','owner',1,'p','m','settled','CNY',1,1);
            INSERT INTO ai_messages(id,conversation_id,role,content,parts_json,created_at) VALUES
                ('expired','saved','assistant','图片已删除','[]',1),
                ('no-image','saved','assistant','图片已删除','[]',1),
                ('other-text','saved','assistant','其他文字','[]',1);
        `));
        await applyMigrations(store, rest);
        await withNative(store, db => {
            const rows = db.prepare("SELECT id,parts_json FROM ai_messages").all();
            expect(Object.fromEntries(rows.map(r => [r.id, JSON.parse(String(r.parts_json))]))).toEqual({
                expired: [{ type: "image-deleted" }], "no-image": [], "other-text": [],
            });
            expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        });
    }));
