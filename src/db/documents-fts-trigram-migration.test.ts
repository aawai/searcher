import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { DatabaseStore } from "./database.ts";
import {
    applyMigrations,
    readRollbackSql,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

const TRIGRAM_MIGRATION_IDX = 26;

const SEED = `
    INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
    VALUES ('owner', 'owner', 'Owner', 'hash', 1, 1), ('other', 'other', 'Other', 'hash', 1, 1);
    INSERT INTO documents (id, user_id, title, current_body, deleted_at, created_at, updated_at) VALUES
        ('live', 'owner', '散步', '今天的灵感来源是散步', NULL, 1, 1),
        ('trashed', 'owner', '回收', '被删除的灵感来源', 5, 1, 1),
        ('theirs', 'other', NULL, '别人的灵感来源', NULL, 1, 1);
`;

function matchIds(store: DatabaseStore, phrase: string): Promise<string[]> {
    return withNative(store, (native) =>
        native.prepare(
            "SELECT document_id FROM documents_fts WHERE documents_fts MATCH ? ORDER BY document_id",
        ).all(`"${phrase}"`).map((row) => String(row.document_id)));
}

function withSeededPreTrigram(
    fn: (
        store: DatabaseStore,
        applyTrigram: () => Promise<void>,
    ) => Promise<void>,
) {
    return withMigrationStore(
        TRIGRAM_MIGRATION_IDX,
        async ({ store, target }) => {
            await withNative(store, (native) => native.exec(SEED));
            await fn(store, () => applyMigrations(store, [target]));
        },
        { withLedger: true },
    );
}

test("trigram migration rebuilds the index from live documents so CJK substrings match", async () => {
    await withSeededPreTrigram(async (store, applyTrigram) => {
        // Before: unicode61 treats the CJK run as one token.
        assertEquals(await matchIds(store, "来源是"), []);
        await applyTrigram();
        assertEquals(await matchIds(store, "来源是"), ["live"]);
        assertEquals(await matchIds(store, "灵感来源"), ["live", "theirs"]);
        assertEquals(await matchIds(store, "被删除"), []);
    });
});

test("trigram index stays in sync with edits, soft delete and restore", async () => {
    await withSeededPreTrigram(async (store, applyTrigram) => {
        await applyTrigram();
        await withNative(store, (native) =>
            native.exec(
                "UPDATE documents SET current_body = '傍晚的咖啡馆' WHERE id = 'live'",
            ));
        assertEquals(await matchIds(store, "咖啡馆"), ["live"]);
        assertEquals(await matchIds(store, "来源是"), []);

        await withNative(
            store,
            (native) =>
                native.exec(
                    "UPDATE documents SET deleted_at = 9 WHERE id = 'live'",
                ),
        );
        assertEquals(await matchIds(store, "咖啡馆"), []);

        await withNative(store, (native) =>
            native.exec(
                "UPDATE documents SET deleted_at = NULL WHERE id = 'live'",
            ));
        assertEquals(await matchIds(store, "咖啡馆"), ["live"]);
    });
});

test("rollback SQL restores the unicode61 index without touching documents", async () => {
    await withSeededPreTrigram(async (store, applyTrigram) => {
        await applyTrigram();
        const rollback = await readRollbackSql("0026_documents_fts_trigram");
        await withNative(store, (native) => native.exec(rollback));

        // unicode61 semantics are back: whole-token match only, same live rows indexed.
        assertEquals(await matchIds(store, "来源是"), []);
        assertEquals(await matchIds(store, "今天的灵感来源是散步"), ["live"]);
        await withNative(store, (native) => {
            assertEquals(
                native.prepare("SELECT count(*) AS n FROM documents").all(),
                [{ n: 3 }],
            );
            native.exec(
                "UPDATE documents SET current_body = 'syncedafterrollback' WHERE id = 'live'",
            );
        });
        assertEquals(await matchIds(store, "syncedafterrollback"), ["live"]);
    });
});
