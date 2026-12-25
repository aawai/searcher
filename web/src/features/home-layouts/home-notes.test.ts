import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { makeDocumentDto } from "../../testing/helpers.ts";
import {
    type HomeNoteItem,
    needsNoteRefresh,
    setNote,
    sortNotes,
} from "./home-notes.ts";

const note = (
    id: string,
    homeSortOrder: number,
    overrides: Partial<HomeNoteItem> = {},
): HomeNoteItem =>
    makeDocumentDto({
        id,
        title: null,
        displayTitle: id,
        snippet: "",
        notebookId: "notebook",
        isHomeFixed: true,
        homeSortOrder,
        createdAt: 1,
        updatedAt: 1,
        body: "",
        ...overrides,
    });

test("home notes: sortNotes, needsNoteRefresh, and setNote version guards", () => {
    const input = [
        note("beta", 2, { createdAt: 20 }),
        note("alpha", 2, { createdAt: 20 }),
        note("first", 1, { createdAt: 30 }),
        note("unpinned", 0, { isHomeFixed: false }),
    ];
    assertEquals(sortNotes(input).map((i) => i.id), ["first", "alpha", "beta"]);
    assertEquals(input.map((i) => i.id), [
        "beta",
        "alpha",
        "first",
        "unpinned",
    ]);

    const current = note("a", 1, { version: 3 });
    assertEquals(needsNoteRefresh(undefined, 1), true);
    assertEquals(needsNoteRefresh(current, 3), false);
    assertEquals(needsNoteRefresh(current, 4), true);

    const notes = [note("a", 1, { version: 2 }), note("b", 2)];
    assertEquals(setNote(notes, "a", null).map((i) => i.id), ["b"]);
    assertEquals(
        setNote(notes, "a", note("a", 1, { version: 1 }))[0].version,
        2,
    );
    assertEquals(
        setNote(notes, "a", note("a", 1, { version: 3 }))[0].version,
        3,
    );
    assertEquals(
        setNote(notes, "c", note("c", 0)).map((i) => i.id),
        ["c", "a", "b"],
    );
});
