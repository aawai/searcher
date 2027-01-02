import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

test.each([68, 77])("从迁移 %i 前升级仅冻结存量共享服务商的新付费用途，保留个人配置和原停用状态", async (version) => {
    await withMigrationStore(version, async ({ store, rest }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, (db) => db.exec(`
            INSERT INTO ai_providers (id, owner_user_id, scope, name, base_url, encrypted_api_key, enabled, created_at, updated_at)
            VALUES ('shared', NULL, 'system', 'Shared', 'https://example.com/v1', 'old', 0, 1, 1),
                   ('personal', 'owner', 'user', 'Personal', 'https://example.com/v1', 'private', 1, 1, 1);
        `));
        await applyMigrations(store, rest);
        await withNative(store, (db) => {
            db.exec(`INSERT INTO ai_providers (id, owner_user_id, scope, name, base_url, encrypted_api_key, created_at, updated_at)
                VALUES ('new', NULL, 'system', 'New', 'https://example.com/v1', 'fresh', 2, 2)`);
            assertEquals(db.prepare("SELECT id, shared_usage_pending, manual_only, enabled, encrypted_api_key FROM ai_providers ORDER BY id").all(), [
                { id: "new", shared_usage_pending: 0, manual_only: 0, enabled: 1, encrypted_api_key: "fresh" },
                { id: "personal", shared_usage_pending: 0, manual_only: 0, enabled: 1, encrypted_api_key: "private" },
                { id: "shared", shared_usage_pending: 1, manual_only: 0, enabled: 0, encrypted_api_key: "old" },
            ]);
            assertEquals(db.prepare("PRAGMA foreign_key_check").all(), []);
        });
    });
});

test("AI workspace upgrade preserves Provider data and reconstructs legacy variants", async () => {
    await withMigrationStore(13, async ({ store, rest }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO ai_providers (id, owner_user_id, scope, name, base_url, encrypted_api_key, created_at, updated_at)
                VALUES ('provider', 'owner', 'user', 'Provider', 'https://example.com/v1', 'encrypted', 1, 1);
                INSERT INTO ai_models (id, provider_id, model_id, display_name, updated_at)
                VALUES ('model', 'provider', 'custom', 'Custom', 1);
                INSERT INTO ai_conversations (id, user_id, title, created_at, updated_at)
                VALUES ('conversation', 'owner', 'Legacy', 1, 1);
                INSERT INTO ai_messages (id, conversation_id, role, content, provider_id, model_id, variant_group_id, created_at) VALUES
                    ('u1', 'conversation', 'user', 'u1', 'provider', 'custom', NULL, 10),
                    ('a1', 'conversation', 'assistant', 'a1', 'provider', 'custom', 'a1', 20),
                    ('u2', 'conversation', 'user', 'u2', 'provider', 'custom', NULL, 30),
                    ('a2', 'conversation', 'assistant', 'a2', 'provider', 'custom', NULL, 40),
                    ('a1-retry', 'conversation', 'assistant', 'a1-retry', 'provider', 'custom', 'a1', 50);
            `);
        });
        await applyMigrations(store, rest);
        await withNative(store, (native) => {
            assertEquals(
                native.prepare(
                    "SELECT encrypted_api_key, discovery_mode FROM ai_providers WHERE id='provider'",
                ).all(),
                [{ encrypted_api_key: "encrypted", discovery_mode: "auto" }],
            );
            assertEquals(
                native.prepare(
                    "SELECT id FROM ai_models WHERE provider_id='provider'",
                ).all(),
                [{ id: "model" }],
            );
            assertEquals(
                native.prepare(
                    "SELECT id, parent_message_id, provider_id FROM ai_messages ORDER BY created_at",
                ).all(),
                [
                    {
                        id: "u1",
                        parent_message_id: null,
                        provider_id: "provider",
                    },
                    {
                        id: "a1",
                        parent_message_id: "u1",
                        provider_id: "provider",
                    },
                    {
                        id: "u2",
                        parent_message_id: "a1",
                        provider_id: "provider",
                    },
                    {
                        id: "a2",
                        parent_message_id: "u2",
                        provider_id: "provider",
                    },
                    {
                        id: "a1-retry",
                        parent_message_id: "u1",
                        provider_id: "provider",
                    },
                ],
            );
            assertEquals(
                native.prepare(
                    "SELECT active_leaf_message_id FROM ai_conversations WHERE id='conversation'",
                ).all(),
                [{ active_leaf_message_id: "a1-retry" }],
            );
        });
    });
});
