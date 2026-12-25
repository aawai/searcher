import { test } from "vitest";
import { assertEquals, assertObjectMatch, assertRejects } from "@std/assert";
import { eq } from "drizzle-orm";
import { documents, documentSettings } from "../../db/schema.ts";
import type { UpdateDocumentSettingsInput } from "../../shared/documents.ts";
import { DocumentNotFoundError, DocumentValidationError } from "./errors.ts";
import { DocumentSettingsService } from "./settings.ts";
import { insertTestDoc, openDocsStore, seedUsers } from "./test-helpers.ts";

function uniformSettings(
    margin: number,
    paperSize: UpdateDocumentSettingsInput["paperSize"] = "a4",
    orientation: UpdateDocumentSettingsInput["orientation"] = "portrait",
): UpdateDocumentSettingsInput {
    return {
        paperSize,
        orientation,
        marginTopMm: margin,
        marginRightMm: margin,
        marginBottomMm: margin,
        marginLeftMm: margin,
    };
}

const BASE = uniformSettings(20);

test("settings: owner active 404 guard (missing, foreign user, soft deleted)", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1", "user-2"]);
    await insertTestDoc(ctx.store, { id: "doc-active", userId: "user-1" });
    await insertTestDoc(ctx.store, {
        id: "doc-deleted",
        userId: "user-1",
        deletedAt: 2000,
    });

    const service = new DocumentSettingsService(ctx.store, () => 3000);
    const landscape = uniformSettings(25, "letter", "landscape");

    for (
        const [userId, docId, payload] of [
            ["user-1", "doc-non-existent", BASE],
            ["user-2", "doc-active", landscape],
            ["user-1", "doc-deleted", BASE],
        ] as const
    ) {
        await assertRejects(
            () => service.get(userId, docId),
            DocumentNotFoundError,
        );
        await assertRejects(
            () => service.update(userId, docId, payload),
            DocumentNotFoundError,
        );
    }
});

test("settings: lazy insertion of defaults on get and persistent update upsert", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, { id: "doc-1", userId: "user-1" });
    const service = new DocumentSettingsService(ctx.store, () => 5000);

    assertEquals(await service.get("user-1", "doc-1"), {
        ...BASE,
        updatedAt: 5000,
    });

    const inDb = await ctx.store.run((db) =>
        db.select().from(documentSettings).where(
            eq(documentSettings.documentId, "doc-1"),
        )
    );
    assertEquals(inDb.length, 1);
    assertEquals(inDb[0].paperSize, "a4");

    const next: UpdateDocumentSettingsInput = {
        paperSize: "letter",
        orientation: "landscape",
        marginTopMm: 15,
        marginRightMm: 25,
        marginBottomMm: 35,
        marginLeftMm: 45,
    };
    const updated = await service.update("user-1", "doc-1", next);
    assertEquals(updated, { ...next, updatedAt: 5000 });
    assertEquals(await service.get("user-1", "doc-1"), updated);
});

test("settings: update upserts if row does not exist prior to update", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, { id: "doc-new", userId: "user-1" });
    const service = new DocumentSettingsService(ctx.store, () => 7000);

    const updated = await service.update(
        "user-1",
        "doc-new",
        uniformSettings(10, "letter", "landscape"),
    );
    assertObjectMatch(updated, {
        paperSize: "letter",
        orientation: "landscape",
        marginTopMm: 10,
        updatedAt: 7000,
    });
    assertEquals((await service.get("user-1", "doc-new")).paperSize, "letter");
});

test("settings: strict input validation (paperSize, orientation, margin 5..50 boundaries)", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, { id: "doc-val", userId: "user-1" });
    const service = new DocumentSettingsService(ctx.store, () => 8000);

    const invalid: UpdateDocumentSettingsInput[] = [
        {
            ...BASE,
            paperSize:
                "a3" as unknown as UpdateDocumentSettingsInput["paperSize"],
        },
        {
            ...BASE,
            orientation: "vertical" as unknown as UpdateDocumentSettingsInput[
                "orientation"
            ],
        },
        { ...BASE, marginTopMm: 4.9 },
        { ...BASE, marginRightMm: 50.1 },
        { ...BASE, marginTopMm: Number.NaN },
        { ...BASE, marginRightMm: Number.POSITIVE_INFINITY },
    ];
    for (const payload of invalid) {
        await assertRejects(
            () => service.update("user-1", "doc-val", payload),
            DocumentValidationError,
        );
    }

    const lower = await service.update("user-1", "doc-val", uniformSettings(5));
    assertEquals(lower.marginTopMm, 5);
    const upper = await service.update(
        "user-1",
        "doc-val",
        uniformSettings(50, "letter", "landscape"),
    );
    assertEquals(upper.marginTopMm, 50);
});

test("settings: permanent document deletion cascades to documentSettings", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, { id: "doc-cascade", userId: "user-1" });
    const service = new DocumentSettingsService(ctx.store, () => 10000);

    const count = async () =>
        (await ctx.store.run((db) =>
            db.select().from(documentSettings).where(
                eq(documentSettings.documentId, "doc-cascade"),
            )
        )).length;

    await service.get("user-1", "doc-cascade");
    assertEquals(await count(), 1);
    await ctx.store.run((db) =>
        db.delete(documents).where(eq(documents.id, "doc-cascade"))
    );
    assertEquals(await count(), 0);
});
