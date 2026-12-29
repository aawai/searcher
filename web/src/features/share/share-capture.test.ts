import { test, vi } from "vitest";
import { assertEquals } from "@std/assert";
import { DOCUMENT_TITLE_MAX_LENGTH } from "@shared/documents.ts";
import {
    isSharedNote,
    SHARE_MAX_TAGS,
    SHARE_QUOTE_MAX_LENGTH,
    SHARE_TAG_MAX_LENGTH,
    sharedNote,
    stashSharedNote,
    takeSharedNote,
} from "./share-capture.ts";

const share = (params: Record<string, string>) =>
    sharedNote(new URLSearchParams(params));

test("sharedNote formats title, URL, text, quotes, tags, and rejects empty captures", () => {
    const expectShare = (
        params: Record<string, string>,
        expected: ReturnType<typeof sharedNote>,
    ) => assertEquals(share(params), expected);

    expectShare(
        {
            title: " Example Domain ",
            text: "Worth reading",
            url: "https://example.com/a",
        },
        {
            title: "Example Domain",
            body: "https://example.com/a\n\nWorth reading",
        },
    );
    expectShare(
        { title: "Page", text: "https://example.com/b" },
        { title: "Page", body: "https://example.com/b" },
    );
    expectShare(
        {
            text: "Look at this https://example.com/c",
            url: "https://example.com/c",
        },
        { title: null, body: "https://example.com/c\n\nLook at this" },
    );
    expectShare(
        { text: "a thought\nsecond line" },
        { title: null, body: "a thought\nsecond line" },
    );
    expectShare({}, null);
    expectShare({ title: "  ", text: " ", url: "" }, null);
    expectShare(
        {
            title: "Article",
            url: "https://example.com/post",
            quote: "First line\r\n\r\nSecond line",
            text: "My takeaway",
        },
        {
            title: "Article",
            body:
                "https://example.com/post\n\n> First line\n>\n> Second line\n\nMy takeaway",
        },
    );
    expectShare(
        {
            title: "Reading",
            url: "https://example.com/read",
            quote: "Key insight",
            tags: " #AI, web dev，ai,  灵感 , ##, --- , #design/ui ",
        },
        {
            title: "Reading",
            body:
                "https://example.com/read\n\n> Key insight\n\n#AI #web-dev #灵感 #design/ui",
        },
    );
    expectShare({ quote: "   \n  ", tags: "ai, reading" }, null);
    expectShare({ tags: ",,," }, null);
});

test("sharedNote enforces title, quote, and tag truncation limits safely across surrogate pairs", () => {
    assertEquals(
        share({ title: "x".repeat(DOCUMENT_TITLE_MAX_LENGTH + 5) })?.title
            ?.length,
        DOCUMENT_TITLE_MAX_LENGTH,
    );
    assertEquals(
        share({ title: "x".repeat(DOCUMENT_TITLE_MAX_LENGTH - 1) + "😀" })
            ?.title,
        "x".repeat(DOCUMENT_TITLE_MAX_LENGTH - 1),
    );
    assertEquals(share({ quote: "a".repeat(SHARE_QUOTE_MAX_LENGTH + 20) }), {
        title: null,
        body: `> ${"a".repeat(SHARE_QUOTE_MAX_LENGTH)}`,
    });
    assertEquals(
        share({ quote: "a".repeat(SHARE_QUOTE_MAX_LENGTH - 1) + "😀" }),
        {
            title: null,
            body: `> ${"a".repeat(SHARE_QUOTE_MAX_LENGTH - 1)}`,
        },
    );

    const manyTags = Array.from(
        { length: SHARE_MAX_TAGS + 5 },
        (_, i) => `tag${i + 1}`,
    ).join(",");
    const expectedTags = Array.from(
        { length: SHARE_MAX_TAGS },
        (_, i) => `#tag${i + 1}`,
    ).join(" ");
    assertEquals(share({ title: "T", tags: manyTags }), {
        title: "T",
        body: expectedTags,
    });
    assertEquals(
        share({
            title: "T",
            tags: "x".repeat(SHARE_TAG_MAX_LENGTH - 1) + "😀",
        }),
        { title: "T", body: `#${"x".repeat(SHARE_TAG_MAX_LENGTH - 1)}` },
    );
});

test("stashSharedNote/takeSharedNote and isSharedNote validation", () => {
    const note = { title: "T", body: "https://example.com" };
    assertEquals(stashSharedNote(note), true);
    assertEquals(takeSharedNote(), note);
    assertEquals(takeSharedNote(), null);

    assertEquals(isSharedNote({ title: null, body: "b" }), true);
    assertEquals(isSharedNote({ title: "t", body: "" }), true);
    assertEquals(isSharedNote({ title: 1, body: "b" }), false);
    assertEquals(isSharedNote({ body: "b" }), false);
    assertEquals(isSharedNote(null), false);
    vi.stubGlobal("sessionStorage", {
        setItem: () => {
            throw new Error("quota");
        },
    });
    try {
        assertEquals(stashSharedNote(note), false);
    } finally {
        vi.unstubAllGlobals();
    }
});
