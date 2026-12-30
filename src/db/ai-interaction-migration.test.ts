import { expect, test } from "vitest";
import { applyMigrations, seedRawUsers, withMigrationStore, withNative } from "./migration-test-helpers.ts";

test("0071 不把历史模型当成手动选择，保留原分支、修订及临时租约", () =>
    withMigrationStore(71, async ({ store, rest }) => {
        await seedRawUsers(store, ["owner", "other"]);
        await withNative(store, (db) => db.exec(`
            INSERT INTO ai_conversations(id,user_id,title,active_leaf_message_id,history_enabled,revision,branch_revision,created_at,updated_at)
            VALUES ('old','owner','旧对话','reply',1,9,3,1,5),('temp','other','临时',NULL,0,1,0,2,4);
            INSERT INTO ai_messages(id,conversation_id,role,content,model_id,created_at)
            VALUES ('reply','old','assistant','旧回答','tenant/model',3);
            INSERT INTO ai_temporary_leases(id,conversation_id,user_id,expires_at)
            VALUES ('lease','temp','other',9000000000000);
        `));
        await applyMigrations(store, rest);
        await withNative(store, (db) => {
            expect(db.prepare(`SELECT c.title,c.revision,c.branch_revision,c.updated_at,c.interaction_json,m.content,m.model_id
                FROM ai_conversations c JOIN ai_messages m ON m.id=c.active_leaf_message_id WHERE c.user_id='owner'`).get()).toEqual({
                title: "旧对话", revision: 9, branch_revision: 3, updated_at: 5, interaction_json: null, content: "旧回答", model_id: "tenant/model",
            });
            expect(db.prepare(`SELECT c.interaction_json,l.user_id FROM ai_temporary_leases l
                JOIN ai_conversations c ON c.id=l.conversation_id WHERE l.id='lease' AND c.history_enabled=0`).get())
                .toEqual({ interaction_json: null, user_id: "other" });
            expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        });
    }));
