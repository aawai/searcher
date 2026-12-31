import { expect, test } from "vitest";
import { applyMigrations, seedRawUsers, withMigrationStore, withNative } from "./migration-test-helpers.ts";
import { migrateDatabase } from "./migrate-runner.ts";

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
        await applyMigrations(store, rest.filter(({ idx }) => idx < 76));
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
        await applyMigrations(store, rest.filter(({ idx }) => idx >= 76));
        await withNative(store, (db) => {
            expect(db.prepare(`SELECT p.discovery_mode, m.display_name, m.enabled, i.model_pk, i.message_id
                FROM ai_images i JOIN ai_models m ON i.model_pk=m.id JOIN ai_providers p ON p.id=m.provider_id`).get()).toEqual({
                discovery_mode: "openai-compatible", display_name: "旧别名", enabled: 0, model_pk: "m", message_id: "a",
            });
            expect(db.prepare("SELECT personal_cost_micros,evidence FROM ai_task_attempts WHERE id='saved'").get())
                .toEqual({ personal_cost_micros: 40, evidence: "旧依据" });
            expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        });
    }));

test("0074 迁移将全部历史 ai_task_attempts 标为 legacy_unknown，不按当前服务商范围倒推", () =>
    withMigrationStore(74, async ({ store, rest }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, (db) => db.exec(`
            INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,discovery_mode,created_at,updated_at)
            VALUES ('p_user','owner','user','Personal','https://p.example/v1','k1','auto',1,1),
                   ('p_sys',NULL,'system','Shared','https://s.example/v1','k2','auto',1,1);
            INSERT INTO ai_tasks(id,user_id,key_hash,kind,payload_json,target_json,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
            VALUES ('t1','owner','h1','chat','{}','{}','p_user','m1','{}',0,'succeeded',1,1),
                   ('t2','owner','h2','chat','{}','{}','p_sys','m2','{}',0,'unknown',1,1),
                   ('t3','owner','h3','chat','{}','{}','p_deleted','m3','{}',0,'settled',1,1);
            INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,images,prepared_at,dispatched_at)
            VALUES ('a_user','t1','owner',0,'p_user','m1','settled','USD',0,1,2),
                   ('a_sys','t2','owner',0,'p_sys','m2','unknown','USD',0,1,2),
                   ('a_del','t3','owner',0,'p_deleted','m3','settled','USD',0,1,2);
        `));
        await applyMigrations(store, rest);
        await withNative(store, (db) => {
            expect(
                db.prepare("SELECT id,billing_scope,reserved_tokens FROM ai_task_attempts ORDER BY id").all(),
            ).toEqual([
                { id: "a_del", billing_scope: "legacy_unknown", reserved_tokens: 0 },
                { id: "a_sys", billing_scope: "legacy_unknown", reserved_tokens: 0 },
                { id: "a_user", billing_scope: "legacy_unknown", reserved_tokens: 0 },
            ]);
            const indexes = db
                .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='ai_task_attempts'")
                .all()
                .map((row) => String(row.name));
            expect(indexes).toContain("ai_task_attempt_billing_user_dispatched");
            expect(indexes).toContain("ai_task_attempt_billing_provider_dispatched");
            expect(indexes).toContain("ai_task_attempt_billing_dispatched");
            expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        });
    }));

test("V15 升级演练：重复迁移幂等、遗留个人限额提示、legacy shared_usage_pending 保护与 AI_ROLLOUT 回退安全", () =>
    withMigrationStore(74, async ({ store }) => {
        await seedRawUsers(store, ["owner", "admin"]);
        await withNative(store, (db) => db.exec(`
            UPDATE users SET role='admin' WHERE id='admin';
            INSERT INTO ai_usage_limits(scope,limits_json,revision)
            VALUES ('user:owner','{"maxCalls":10,"maxImages":1,"maxDurationMs":1000,"maxCostMicros":500,"currency":"USD","maxConcurrent":2,"maxStorageBytes":1048576}',2);
            INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,discovery_mode,shared_usage_pending,created_at,updated_at)
            VALUES ('p_shared_pending',NULL,'system','LegacyShared','https://legacy.example/v1','k-legacy','auto',1,1,1),
                   ('p_user','owner','user','Personal','https://personal.example/v1','k-user','auto',0,1,1);
            INSERT INTO ai_models(id,provider_id,model_id,display_name,enabled,visible_to_users,updated_at)
            VALUES ('m_shared','p_shared_pending','legacy-chat','Legacy Chat',1,1,1);
            INSERT INTO ai_tasks(id,user_id,key_hash,kind,payload_json,target_json,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
            VALUES ('t_hist','owner','h-hist','chat','{}','{}','p_deleted','m-old','{}',0,'succeeded',1,1);
            INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,images,prepared_at,dispatched_at)
            VALUES ('a_hist','t_hist','owner',0,'p_deleted','m-old','settled','USD',0,1,2);
            INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,upper_micros,cost_micros,images,prepared_at,dispatched_at,settled_at)
            VALUES ('a_hist_hold','t_hist','owner',1,'p_shared_pending','legacy-chat','settled','USD',80,NULL,0,1,2,3);
        `));
        // T04: run the real Drizzle migration runner TWICE consecutively and verify idempotency.
        await migrateDatabase(store);
        const ledgerCountFirst = await withNative(store, (db) =>
            Number(db.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get()?.n ?? 0),
        );
        await migrateDatabase(store);
        await withNative(store, (db) => {
            expect(Number(db.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get()?.n ?? 0)).toBe(ledgerCountFirst);
            expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
            const cols = db.prepare("PRAGMA table_info(ai_task_attempts)").all() as Array<{ name: string }>;
            expect(cols.some((c) => c.name === "billing_scope")).toBe(true);
            expect(cols.some((c) => c.name === "reserved_tokens")).toBe(true);
            const holdRow = db.prepare("SELECT billing_scope, upper_micros, cost_micros, legacy_hold_paid FROM ai_task_attempts WHERE id='a_hist_hold'").get();
            expect(holdRow).toEqual({ billing_scope: "legacy_unknown", upper_micros: 80, cost_micros: null, legacy_hold_paid: 0 });
            const indexes = db
                .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='ai_task_attempts'")
                .all()
                .map((row) => String(row.name));
            expect(indexes).toContain("ai_task_attempt_billing_user_dispatched");
            expect(indexes).toContain("ai_task_attempt_billing_provider_dispatched");
            expect(indexes).toContain("ai_task_attempt_billing_dispatched");
        });

        const { AiService } = await import("../features/ai/service.ts");
        const { deploymentRollout, needsSharedApproval, rollout } = await import("../features/ai/rollout.ts");
        const service = new AiService({
            store,
            encryptionKey: "test-encryption-key-v15-drill-00",
            fetchFn: async () => new Response("Not Found", { status: 404 }),
        });

        try {
            // Historical attempt stays legacy_unknown and is never backfilled
            await withNative(store, (db) => {
                expect(
                    db.prepare("SELECT billing_scope FROM ai_task_attempts WHERE id='a_hist'").get()?.billing_scope,
                ).toBe("legacy_unknown");
                expect(
                    db.prepare("SELECT shared_usage_pending FROM ai_providers WHERE id='p_shared_pending'").get()?.shared_usage_pending,
                ).toBe(1);
            });

            // Legacy personal limit triggers dismissible notice
            const report = await service.tasks.usage("owner") as { legacyPersonalCostLimitNotice?: boolean };
            expect(report.legacyPersonalCostLimitNotice).toBe(true);

            // Rollback switches fail closed while keeping reads open
            const prevRollout = process.env.AI_ROLLOUT;
            const prevUsers = process.env.AI_ROLLOUT_USERS;
            const prevEnv = process.env.NODE_ENV;
            try {
                delete process.env.AI_ROLLOUT;
                delete process.env.AI_ROLLOUT_USERS;
                process.env.NODE_ENV = "production";
                expect(deploymentRollout().chat).toBe("read");
                expect(needsSharedApproval()).toBe(true);

                process.env.AI_ROLLOUT = "*=read";
                expect(deploymentRollout().chat).toBe("read");
                expect(deploymentRollout().reason).toBe("deployment");

                process.env.AI_ROLLOUT = "bogus-invalid";
                expect(deploymentRollout().chat).toBe("read");
                expect(deploymentRollout().reason).toBe("invalid");

                process.env.AI_ROLLOUT = "*=send";
                process.env.AI_ROLLOUT_USERS = "";
                expect(rollout("owner").chat).toBe("read");
                expect(rollout("admin").chat).toBe("read");
            } finally {
                if (prevRollout === undefined) delete process.env.AI_ROLLOUT;
                else process.env.AI_ROLLOUT = prevRollout;
                if (prevUsers === undefined) delete process.env.AI_ROLLOUT_USERS;
                else process.env.AI_ROLLOUT_USERS = prevUsers;
                if (prevEnv === undefined) delete process.env.NODE_ENV;
                else process.env.NODE_ENV = prevEnv;
            }
        } finally {
            await service.tasks.shutdown();
        }
    }, { withLedger: true }));
