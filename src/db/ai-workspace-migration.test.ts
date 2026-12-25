import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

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
