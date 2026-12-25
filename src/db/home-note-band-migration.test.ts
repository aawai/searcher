import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

test("band migration maps legacy flat columns to band-relative cells", async () => {
    await withMigrationStore(
        "0031_foamy_archangel",
        async ({ store, target }) => {
            await seedRawUsers(store, ["u1"]);
            await withNative(store, (native) => {
                native.exec(`
                    INSERT INTO documents (id, user_id, title, current_body, is_home_fixed, home_sort_order, created_at, updated_at) VALUES
                        ('inner-left', 'u1', 'Inner left', '', 1, 0, 1, 1),
                        ('inner-right', 'u1', 'Inner right', '', 1, 1, 1, 1),
                        ('outer-right', 'u1', 'Outer right', '', 1, 2, 1, 1),
                        ('unplaced', 'u1', 'Unplaced', '', 1, 3, 1, 1);
                    INSERT INTO document_layouts (id, document_id, user_id, col, row, size, updated_at) VALUES
                        ('l-inner-left', 'inner-left', 'u1', 0, 0, 's', 1),
                        ('l-inner-right', 'inner-right', 'u1', 1, 2, 'w', 1),
                        ('l-outer-right', 'outer-right', 'u1', 4, 1, 's', 1),
                        ('l-unplaced', 'unplaced', 'u1', NULL, NULL, 's', 1);
                `);
            });
            await applyMigrations(store, [target]);
            await withNative(store, (native) => {
                assertEquals(
                    native.prepare(
                        "SELECT id, band, col, row, size FROM document_layouts ORDER BY id",
                    ).all(),
                    [
                        {
                            id: "l-inner-left",
                            band: "left",
                            col: 0,
                            row: 0,
                            size: "s",
                        },
                        {
                            id: "l-inner-right",
                            band: "right",
                            col: 0,
                            row: 2,
                            size: "w",
                        },
                        {
                            id: "l-outer-right",
                            band: "right",
                            col: 3,
                            row: 1,
                            size: "s",
                        },
                        {
                            id: "l-unplaced",
                            band: null,
                            col: null,
                            row: null,
                            size: "s",
                        },
                    ],
                );
            });
        },
    );
});
