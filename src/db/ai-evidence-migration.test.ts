import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { migrateDatabase } from "./migrate-runner.ts";
import { withTestStore } from "../testing/helpers.ts";
import { seedRawUsers, withMigrationStore, withNative } from "./migration-test-helpers.ts";

const seed = `
    INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,discovery_mode,created_at,updated_at)
    VALUES ('p','owner','user','Proxy','https://example.org/prefix/v1','cipher','cliproxyapi',1,2),
           ('a',NULL,'system','Auto','https://example.org/v1','secret','auto',3,4),
           ('n',NULL,'system','Native','http://localhost:11434','','cliproxyapi',5,6);
    UPDATE ai_providers SET protocol='ollama',auth_mode='none',manual_only=1,shared_usage_pending=1 WHERE id='n';
    INSERT INTO ai_models(id,provider_id,model_id,display_name,metadata_json,updated_at)
    VALUES ('m','a','remote','Alias','{"discoveryMode":"cliproxyapi","homeChat":{"chat":false,"textOutput":true},"fields":{"chat":{"source":"home","value":false,"updatedAt":11},"streaming":{"source":"home","value":false}},"manualFields":{"vision":{"source":"manual","value":false,"automatic":{"source":"home","value":true}}}}',8),
           ('u','p','unknown','Unknown',NULL,9),
           ('manual','p','added','Manual','{"catalogSource":"manual","alias":"home"}',10),
           ('gone','p','old','Gone','{"withdrawn":{"isDefault":true}}',11),
           ('listed','p','listed','Listed','{"discoveryMode":"openai-compatible"}',12),
           ('derived','p','derived','Derived','{"homeChat":{"textOutput":true},"fields":{"chat":{"source":"home","value":true}}}',13);
    UPDATE ai_models SET is_default=1 WHERE id='u';
    UPDATE ai_models SET enabled=0,visible_to_users=0 WHERE id='gone';
    UPDATE ai_models SET supports_text=0,supports_streaming=0 WHERE id='m';
    INSERT INTO ai_model_rates VALUES ('p','unknown','{"price":42}',2);
    INSERT INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at) VALUES ('u','chat','stale',99);
    INSERT INTO ai_purpose_defaults(user_id,space_id,purpose,model_pk) VALUES ('owner','','chat','u'),('owner','s','chat','u');
    INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES ('c','owner','History',1,9);
    INSERT INTO ai_messages(id,conversation_id,role,content,provider_id,model_id,created_at)
    VALUES ('msg','c','assistant','reply','p','unknown',9);
`;

test("0076 restores and upgrades a legacy snapshot without losing restrictions, preferences or references", () =>
    withMigrationStore(76, async ({ store, target }) => {
        await seedRawUsers(store, ["owner"]);
        const backup = await withNative(store, (db) => {
            db.exec(seed);
            const bytes = db.serialize();
            expect(() => store.migrate([...target.statements, "SELECT * FROM interrupted_upgrade"])).toThrow(/interrupted_upgrade/);
            expect(db.prepare("SELECT discovery_mode FROM ai_providers WHERE id='p'").get()?.discovery_mode).toBe("cliproxyapi");
            expect(db.prepare("SELECT metadata_json FROM ai_models WHERE id='u'").get()?.metadata_json).toBeNull();
            expect(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1);
            return bytes;
        });
        for (const restore of [false, true]) {
            if (restore) await store.exclusiveRestore((_, replace) => replace(backup));
            await migrateDatabase(store);
            await migrateDatabase(store);
            await withNative(store, (db) => {
                expect(db.prepare("SELECT * FROM ai_providers ORDER BY id").all()).toMatchObject([
                    { id: "a", discovery_mode: "auto", scope: "system" },
                    { id: "n", discovery_mode: "auto", protocol: "ollama", manual_only: 1, shared_usage_pending: 1, auth_mode: "none" },
                    { id: "p", owner_user_id: "owner", base_url: "https://example.org/prefix/v1", encrypted_api_key: "cipher",
                        discovery_mode: "openai-compatible", protocol: "openai-compatible", updated_at: 2 },
                ]);
                expect(() => db.exec("UPDATE ai_providers SET discovery_mode='cliproxyapi' WHERE id='p'")).toThrow(/CHECK/);
                const rows = db.prepare("SELECT * FROM ai_models ORDER BY id").all();
                const meta = Object.fromEntries(rows.map((row) => [String(row.id), JSON.parse(String(row.metadata_json))]));
                expect(meta).toEqual({
                    m: { legacyUnverified: true, legacyChat: { chat: false, textOutput: true }, fields: {
                        chat: { source: "legacy", value: false, updatedAt: 11, version: "legacy" },
                        streaming: { source: "legacy", value: false, updatedAt: 0, version: "legacy" },
                        vision: { source: "legacy", value: true, updatedAt: 0, version: "legacy" },
                    }, manualFields: { vision: { source: "manual", value: false, updatedAt: 0, version: "legacy", automatic: { source: "legacy", value: true } } } },
                    u: { legacyUnverified: true }, manual: { catalogSource: "manual", alias: "home" },
                    gone: { withdrawn: { isDefault: true }, legacyUnverified: true }, listed: { discoveryMode: "openai-compatible" },
                    derived: { legacyUnverified: true, legacyChat: { textOutput: true }, fields: { chat: { source: "derived", value: true, version: "legacy", updatedAt: 0 } } },
                });
                expect(rows.find((row) => row.id === "gone")).toMatchObject({ enabled: 0, visible_to_users: 0 });
                expect(rows.find((row) => row.id === "u")?.is_default).toBe(1);
                expect(rows.find((row) => row.id === "m")).toMatchObject({ supports_text: 0, supports_streaming: 0, display_name: "Alias" });
                expect(db.prepare("SELECT model_pk FROM ai_purpose_defaults").all()).toEqual([{ model_pk: "u" }, { model_pk: "u" }]);
                expect(db.prepare("SELECT configuration_id,checked_at FROM ai_capability_checks").get()).toEqual({ configuration_id: "stale", checked_at: 99 });
                expect(db.prepare("SELECT rate_json FROM ai_model_rates WHERE provider_id='p'").get()?.rate_json).toBe('{"price":42}');
                expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
                expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
                db.exec("DELETE FROM ai_providers WHERE id='p'");
                expect(db.prepare("SELECT label FROM ai_history_origins WHERE message_id='msg'").get()?.label).toBe("Unknown · Proxy");
                expect(db.prepare("SELECT * FROM ai_model_rates").all()).toEqual([]);
                expect(db.prepare("SELECT * FROM ai_capability_checks").all()).toEqual([]);
            });
        }
    }, { withLedger: true }));

test("0076 keeps real same-connection chat evidence without granting other purposes", () =>
    withMigrationStore(76, async ({ store, target }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, (db) => {
            db.exec(seed);
            const chatId = (binding: unknown) => createHash("sha256").update(JSON.stringify([
                "p", "owner", "user", "https://example.org/prefix/v1", "cipher", "openai-compatible", "key",
                true, "u", "unknown", "chat", binding,
            ])).digest("hex");
            const toolsId = createHash("sha256").update(JSON.stringify([
                "p", "owner", "user", "https://example.org/prefix/v1", "cipher", "openai-compatible", "key",
                true, "u", "unknown", "tools", true,
            ])).digest("hex");
            db.prepare("UPDATE ai_capability_checks SET configuration_id=?").run(chatId([true, true]));
            db.prepare("INSERT INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at,reason) VALUES ('u','tools',?,45,'unsupported')").run(toolsId);
            db.exec("INSERT INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at,reason) VALUES ('u','vision','',50,'expired')");
            store.migrate(target.statements);
            expect(db.prepare("SELECT metadata_json FROM ai_models WHERE id='u'").get()?.metadata_json).toBe('{"legacyUnverified":true}');
            expect(db.prepare("SELECT purpose,configuration_id,checked_at,reason FROM ai_capability_checks ORDER BY purpose").all()).toEqual([
                { purpose: "chat", configuration_id: chatId(null), checked_at: 99, reason: null },
                { purpose: "tools", configuration_id: expect.not.stringMatching(/^$/), checked_at: 45, reason: "unsupported" },
                { purpose: "vision", configuration_id: "", checked_at: 50, reason: "expired" },
            ]);
        });
    }));

test("0076 retains home web checks against converted metadata and expires them on key rotation", () =>
    withMigrationStore(76, async ({ store, target }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, db => {
            db.exec(seed);
            const webId = (key: string, mode: string) => createHash("sha256").update(JSON.stringify([
                "p", "owner", "user", "https://example.org/prefix/v1", key, "openai-compatible", "key",
                true, "u", "unknown", "nativeWebSearch", mode,
            ])).digest("hex");
            const current = webId("cipher", "openai_responses");
            db.exec(`UPDATE ai_models SET metadata_json='{"fields":{"nativeWebSearch":{"value":true,"source":"home","version":"1","updatedAt":12}}}' WHERE id='u'`);
            const set = db.prepare("UPDATE ai_capability_checks SET purpose='nativeWebSearch',configuration_id=?,reason=? WHERE model_pk='u'");
            const get = db.prepare("SELECT configuration_id,reason,checked_at FROM ai_capability_checks WHERE model_pk='u'");
            set.run(current, "未返回搜索结果");
            store.migrate(target.statements);
            expect(get.get()).toEqual({ configuration_id: current, reason: "未返回搜索结果", checked_at: 99 });
            expect(get.get()?.configuration_id).not.toBe(webId("rotated", "openai_responses"));
        });
    }));

test("0076 syncs legacy home reasoning denial into discovered reasoning", () =>
    withMigrationStore(76, async ({ store, target }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, db => {
            db.exec(seed);
            db.exec(`UPDATE ai_models SET metadata_json='${JSON.stringify({
                manualFields: { reasoning: { source: "manual", value: { enabled: true }, automatic: { source: "home", value: { status: "unsupported", levels: [], source: "provider" } } } },
            })}' WHERE id='u'`);
            store.migrate(target.statements);
            const meta = JSON.parse(String(db.prepare("SELECT metadata_json FROM ai_models WHERE id='u'").get()?.metadata_json));
            expect(meta.fields.reasoning).toMatchObject({ source: "legacy", value: { status: "unsupported" } });
            expect(meta.capabilities.discovered.reasoning).toMatchObject({ status: "unsupported" });
        });
    }));

test("0076 rejects malformed or contradictory evidence before switching the provider constraint", () =>
    withMigrationStore(76, async ({ store, target }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, (db) => {
            db.exec(seed);
            for (const raw of ["{", '{"homeChat":{"chat":false},"fields":{"chat":{"source":"home","value":true}}}']) {
                db.prepare("UPDATE ai_models SET metadata_json=? WHERE id='u'").run(raw);
                expect(() => store.migrate(target.statements)).toThrow(/model u/);
                expect(db.prepare("SELECT metadata_json FROM ai_models WHERE id='u'").get()?.metadata_json).toBe(raw);
            }
        });
    }));

test("migrateDatabase idempotently repairs legacy same-connection chat checks without reviving rotated keys", () =>
    withTestStore(async (store) => {
        await seedRawUsers(store, ["owner"]);
        const chatId = (key: string, pk: string, modelId: string, binding: unknown) => createHash("sha256").update(JSON.stringify([
            "p", "owner", "user", "https://api.deepseek.com", key, "openai-compatible", "key",
            true, pk, modelId, "chat", binding,
        ])).digest("hex");
        const legacySameConn = chatId("cipher", "m", "deepseek-flash", [true, true]);
        const expectedCurrent = chatId("cipher", "m", "deepseek-flash", null);
        const rotatedOld = chatId("old-cipher", "r", "deepseek-flash-rotated", [true, true]);
        await withNative(store, (db) => {
            db.exec(`
                INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,discovery_mode,created_at,updated_at)
                VALUES ('p','owner','user','DeepSeek','https://api.deepseek.com','cipher','auto',1,2);
                INSERT INTO ai_models(id,provider_id,model_id,display_name,metadata_json,updated_at)
                VALUES ('m','p','deepseek-flash','DeepSeek-V4.1-Flash','{"capabilities":{"overrides":{"vision":true}}}',3),
                       ('r','p','deepseek-flash-rotated','Rotated','{"capabilities":{"overrides":{"vision":true}}}',4);
            `);
            db.prepare("INSERT INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at,reason) VALUES (?,?,?,?,?)")
                .run("m", "chat", legacySameConn, 100, null);
            db.prepare("INSERT INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at,reason) VALUES (?,?,?,?,?)")
                .run("r", "chat", rotatedOld, 100, null);
        });
        await migrateDatabase(store);
        await migrateDatabase(store);
        await withNative(store, (db) => {
            const rows = db.prepare("SELECT model_pk, configuration_id, reason FROM ai_capability_checks ORDER BY model_pk").all();
            expect(rows).toEqual([
                { model_pk: "m", configuration_id: expectedCurrent, reason: null },
                { model_pk: "r", configuration_id: rotatedOld, reason: null },
            ]);
            // Does not alter metadata_json
            expect(db.prepare("SELECT metadata_json FROM ai_models WHERE id='m'").get()?.metadata_json)
                .toBe('{"capabilities":{"overrides":{"vision":true}}}');
        });
    }));

test("repairLegacyCapabilityChecks does not rewrite post-0076 nativeWebSearch checks invalidated by connection denial", () =>
    withTestStore(async (store) => {
        await seedRawUsers(store, ["owner"]);
        const webCheckId = createHash("sha256").update(JSON.stringify([
            "p", "owner", "user", "https://api.example.com/v1", "cipher", "openai-compatible", "key",
            true, "m_web", "gpt-web", "nativeWebSearch", "openai_responses",
        ])).digest("hex");
        const meta = JSON.stringify({
            capabilities: { overrides: { nativeWebSearch: { mode: "openai_responses" } } },
            fields: { nativeWebSearch: { value: false, source: "provider", version: "2", updatedAt: 200 } },
        });
        await withNative(store, (db) => {
            db.exec(`
                INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,discovery_mode,created_at,updated_at)
                VALUES ('p','owner','user','Example','https://api.example.com/v1','cipher','auto',1,2);
            `);
            db.prepare(
                "INSERT INTO ai_models(id,provider_id,model_id,display_name,metadata_json,updated_at) VALUES (?,?,?,?,?,?)",
            ).run("m_web", "p", "gpt-web", "GPT Web", meta, 3);
            db.prepare(
                "INSERT INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at,reason) VALUES (?,?,?,?,?)",
            ).run("m_web", "nativeWebSearch", webCheckId, 100, null);
        });
        await migrateDatabase(store);
        await migrateDatabase(store);
        await withNative(store, (db) => {
            const row = db
                .prepare("SELECT configuration_id, reason FROM ai_capability_checks WHERE model_pk='m_web' AND purpose='nativeWebSearch'")
                .get();
            expect(row).toEqual({ configuration_id: webCheckId, reason: null });
        });
    }));
