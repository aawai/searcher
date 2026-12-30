import { expect, test } from "vitest";
import { applyMigrations, seedRawUsers, withMigrationStore, withNative } from "./migration-test-helpers.ts";

test("旧库升级保留 Home、原始模型和个人历史，按已有凭据回填首个终态与图片产出", () =>
    withMigrationStore(69, async ({ store, rest }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, (db) => db.exec(`
            INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,discovery_mode,created_at,updated_at)
            VALUES ('p','owner','user','Old','https://proxy.example/v1','original','cliproxyapi',1,2);
            INSERT INTO ai_models(id,provider_id,model_id,display_name,enabled,updated_at)
            VALUES ('m','p','tenant/gpt-image-2','旧别名',0,2);
            INSERT INTO ai_tasks(id,user_id,key_hash,kind,payload_json,target_json,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
            VALUES ('t','owner','old','image-generation','{}','{}','p','tenant/gpt-image-2','{}',1,'unknown',1,9),
                   ('active','owner','new','chat','{}','{}','p','chat','{}',1,'running',1,12);
            INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,images,prepared_at,dispatched_at,personal_cost_micros,evidence)
            VALUES ('saved','t','owner',0,'p','tenant/gpt-image-2','settled','USD',1,2,3,40,'旧依据'),
                   ('lost','t','owner',1,'p','tenant/gpt-image-2','settled','USD',1,5,6,NULL,NULL),
                   ('held','active','owner',0,'p','chat','prepared','USD',0,7,NULL,NULL,NULL);
            INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES ('c','owner','Old',1,9);
            INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES ('a','c','assistant','image',9);
            INSERT INTO ai_images(id,user_id,conversation_id,message_id,task_id,position,asset_id,model_pk,model_id,provider_name,size,prompt,bytes,mime_type,created_at)
            VALUES ('i','owner','c','a','t',1,'asset','m','tenant/gpt-image-2','Old','1024x1024','graphic',10,'image/png',9);
        `));
        await applyMigrations(store, rest);
        await withNative(store, (db) => {
            expect(db.prepare(`SELECT discovery_mode,protocol,auth_mode,encrypted_api_key,m.id,model_id,display_name,m.enabled
                FROM ai_providers p JOIN ai_models m ON p.id=m.provider_id`).get()).toEqual({
                discovery_mode: "cliproxyapi", protocol: "openai-compatible", auth_mode: "key", encrypted_api_key: "original",
                id: "m", model_id: "tenant/gpt-image-2", display_name: "旧别名", enabled: 0,
            });
            expect(db.prepare("SELECT terminal_at FROM ai_tasks WHERE id='active'").get()?.terminal_at).toBeNull();
            db.exec(`UPDATE ai_tasks SET status='partial',updated_at=44 WHERE id='t';
                UPDATE ai_tasks SET status='failed',updated_at=45 WHERE id='active';`);
            expect(db.prepare("SELECT terminal_at FROM ai_tasks ORDER BY id").all()).toEqual([{ terminal_at: 45 }, { terminal_at: 9 }]);
            expect(db.prepare(`SELECT requested_images,reported_images,personal_cost_micros,evidence,cost_micros,received_at
                FROM ai_task_attempts WHERE task_id='t' ORDER BY ordinal`).all()).toEqual([
                { requested_images: 1, reported_images: 1, personal_cost_micros: 40, evidence: "旧依据", cost_micros: null, received_at: null },
                { requested_images: 1, reported_images: null, personal_cost_micros: null, evidence: null, cost_micros: null, received_at: null },
            ]);
            db.exec("INSERT OR REPLACE INTO ai_restore_state(id,lineage) VALUES (1,'current'); DELETE FROM ai_task_attempts WHERE id='held'");
            const state = db.prepare("SELECT lineage FROM ai_restore_state WHERE id=1");
            expect(state.get()!.lineage).toBe("current");
            db.exec("DELETE FROM ai_task_attempts WHERE id='lost'");
            expect(state.get()!.lineage).not.toBe("current");
            expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        });
    }));
