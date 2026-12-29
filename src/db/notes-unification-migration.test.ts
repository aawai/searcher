import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import type { DatabaseStore } from "./database.ts";
import { migrateDatabase } from "./migrate.ts";
import { withMigrationStore, withNative } from "./migration-test-helpers.ts";

const UNIFICATION_IDX = 24;

const LEGACY_SEED = `
    INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
    VALUES ('owner', 'owner', 'Owner', 'hash', 1, 1);
    INSERT INTO documents (id, user_id, notebook_id, title, current_body, current_version, is_favorite, deleted_at, created_at, updated_at)
    VALUES ('doc-1', 'owner', NULL, 'Legacy document', 'upgrade body', 1, 0, NULL, 1, 1);
    INSERT INTO document_versions (id, document_id, user_id, version, title, body, reason, created_at)
    VALUES ('dv-1', 'doc-1', 'owner', 1, 'Legacy document', 'upgrade body', 'snapshot', 1);
    INSERT INTO document_settings (document_id, user_id, updated_at)
    VALUES ('doc-1', 'owner', 1);
    INSERT INTO document_assets (id, document_id, user_id, mime_type, byte_size, sha256, original_name, storage_ref, data, created_at)
    VALUES ('asset-1', 'doc-1', 'owner', 'image/png', 1, 'hash', 'a.png', 'ref', X'00', 1);
    INSERT INTO notes (id, user_id, title, current_body, content, current_version, is_pinned, is_home_fixed, color, sort_order, created_at, updated_at)
    VALUES ('note-1', 'owner', 'Legacy note', 'note body', 'note body', 1, 0, 1, 'amber', 0, 1, 1);
    INSERT INTO note_versions (id, note_id, user_id, version, title, body, reason, created_at)
    VALUES ('nv-1', 'note-1', 'owner', 1, 'Legacy note', 'note body', 'snapshot', 1);
    INSERT INTO note_layouts (id, note_id, user_id, device_class, updated_at)
    VALUES ('nl-1', 'note-1', 'owner', 'desktop', 1);
`;

function withUpgradedLegacyDb(fn: (store: DatabaseStore) => Promise<void>) {
    return withMigrationStore(
        UNIFICATION_IDX,
        async ({ store }) => {
            await withNative(store, (native) => native.exec(LEGACY_SEED));
            await migrateDatabase(store);
            await fn(store);
        },
        { withLedger: true },
    );
}

test("notes unification upgrade keeps documents and removes legacy notes data", async () => {
    await withUpgradedLegacyDb((store) =>
        withNative(store, (native) => {
            assertEquals(
                native.prepare(
                    "SELECT name FROM sqlite_master WHERE name LIKE 'note%' ORDER BY name",
                ).all(),
                [],
            );
            assertEquals(
                native.prepare(
                    "SELECT id, title, current_body, is_home_fixed, home_sort_order FROM documents",
                ).all(),
                [{
                    id: "doc-1",
                    title: "Legacy document",
                    current_body: "upgrade body",
                    is_home_fixed: 0,
                    home_sort_order: 0,
                }],
            );
            assertEquals(
                native.prepare(
                    `SELECT
                        (SELECT count(*) FROM document_versions) AS versions,
                        (SELECT count(*) FROM document_settings) AS settings,
                        (SELECT count(*) FROM document_assets) AS assets`,
                ).all(),
                [{ versions: 1, settings: 1, assets: 0 }],
            );
            assertEquals(
                native.prepare("PRAGMA foreign_key_check").all(),
                [],
            );
        })
    );
});

test("upgraded documents keep FTS sync, accept nullable titles and drop document colors", async () => {
    await withUpgradedLegacyDb((store) =>
        withNative(store, (native) => {
            native.exec(
                "UPDATE documents SET current_body = 'searchable after upgrade' WHERE id = 'doc-1'",
            );
            assertEquals(
                native.prepare(
                    `SELECT m.document_id
                     FROM documents_fts
                     JOIN document_fts_map m ON m.fts_rowid = documents_fts.rowid
                     WHERE documents_fts MATCH 'searchable'`,
                ).all(),
                [{ document_id: "doc-1" }],
            );
            native.exec(`
                INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                VALUES ('doc-null', 'owner', NULL, 'fresh', 2, 2);
                INSERT INTO document_versions (id, document_id, user_id, version, title, body, reason, created_at)
                VALUES ('dv-null', 'doc-null', 'owner', 1, NULL, 'fresh', 'snapshot', 2);
            `);
            assertEquals(
                native.prepare(
                    "SELECT name FROM pragma_table_info('documents') WHERE name = 'color'",
                ).all(),
                [],
            );
            assertEquals(
                native.prepare("SELECT body FROM documents_fts ORDER BY body").all(),
                [{ body: "fresh" }, { body: "searchable after upgrade" }],
            );
            native.exec(`
                INSERT INTO document_tags (document_id, user_id, tag)
                VALUES ('doc-1', 'owner', 'legacy');
                INSERT INTO document_links (source_document_id, user_id, target_norm, raw_target)
                VALUES ('doc-1', 'owner', 'target', 'Target');
                UPDATE documents SET deleted_at = 3 WHERE id = 'doc-1';
            `);
            assertEquals(
                native.prepare("SELECT body FROM documents_fts").all(),
                [{ body: "fresh" }],
            );
            assertEquals(
                native.prepare(`SELECT
                    (SELECT count(*) FROM document_fts_map WHERE document_id = 'doc-1') AS mappings,
                    (SELECT count(*) FROM document_tags WHERE document_id = 'doc-1') AS tags,
                    (SELECT count(*) FROM document_links WHERE source_document_id = 'doc-1') AS links`).all(),
                [{ mappings: 0, tags: 0, links: 0 }],
            );
            assertThrows(() =>
                native.exec(
                    "INSERT INTO documents (id, user_id, title, current_body, color, created_at, updated_at) VALUES ('doc-red', 'owner', 'x', '', 'red', 2, 2)",
                )
            );
        })
    );
});
