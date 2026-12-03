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

Deno.test("share: the page title is the title, the URL then the text is the body", () => {
    assertEquals(
        share({
            title: " Example Domain ",
            text: "Worth reading",
            url: "https://example.com/a",
        }),
        {
            title: "Example Domain",
            body: "https://example.com/a\n\nWorth reading",
        },
    );
});

Deno.test("share: a link sent as text alone is the URL", () => {
    // Android share sheets commonly put the link in `text`, not `url`.
    assertEquals(share({ title: "Page", text: "https://example.com/b" }), {
        title: "Page",
        body: "https://example.com/b",
    });
});

Deno.test("share: text that repeats the URL does not duplicate it", () => {
    assertEquals(
        share({
            text: "Look at this https://example.com/c",
            url: "https://example.com/c",
        }),
        { title: null, body: "https://example.com/c\n\nLook at this" },
    );
});

Deno.test("share: text without a URL is kept as the body", () => {
    assertEquals(share({ text: "a thought\nsecond line" }), {
        title: null,
        body: "a thought\nsecond line",
    });
});

Deno.test("share: nothing to record yields no note", () => {
    assertEquals(share({}), null);
    assertEquals(share({ title: "  ", text: " ", url: "" }), null);
});

Deno.test("share: an over-long page title is cut to the note title limit", () => {
    const note = share({ title: "x".repeat(DOCUMENT_TITLE_MAX_LENGTH + 5) });
    assertEquals(note?.title?.length, DOCUMENT_TITLE_MAX_LENGTH);
    // Never leaves half of a surrogate pair behind.
    const emoji = share({
        title: "x".repeat(DOCUMENT_TITLE_MAX_LENGTH - 1) + "😀",
    });
    assertEquals(emoji?.title, "x".repeat(DOCUMENT_TITLE_MAX_LENGTH - 1));
});

Deno.test("share: a stashed note is taken once", () => {
    const note = { title: "T", body: "https://example.com" };
    stashSharedNote(note);
    assertEquals(takeSharedNote(), note);
    assertEquals(takeSharedNote(), null);
});

Deno.test("share: only well-formed values pass as a shared note", () => {
    assertEquals(isSharedNote({ title: null, body: "b" }), true);
    assertEquals(isSharedNote({ title: "t", body: "" }), true);
    assertEquals(isSharedNote({ title: 1, body: "b" }), false);
    assertEquals(isSharedNote({ body: "b" }), false);
    assertEquals(isSharedNote(null), false);
});

Deno.test("share: quote is formatted as a markdown blockquote after the URL", () => {
    assertEquals(
        share({
            title: "Article",
            url: "https://example.com/post",
            quote: "First line\r\n\r\nSecond line",
            text: "My takeaway",
        }),
        {
            title: "Article",
            body:
                "https://example.com/post\n\n> First line\n>\n> Second line\n\nMy takeaway",
        },
    );
});

Deno.test("share: quote alone is recorded and over-long quotes are truncated safely", () => {
    const overlong = "a".repeat(SHARE_QUOTE_MAX_LENGTH + 20);
    const note = share({ quote: overlong });
    assertEquals(note, {
        title: null,
        body: `> ${"a".repeat(SHARE_QUOTE_MAX_LENGTH)}`,
    });

    // Never leaves half of a surrogate pair behind.
    const emojiNote = share({
        quote: "a".repeat(SHARE_QUOTE_MAX_LENGTH - 1) + "😀",
    });
    assertEquals(emojiNote, {
        title: null,
        body: `> ${"a".repeat(SHARE_QUOTE_MAX_LENGTH - 1)}`,
    });
});

Deno.test("share: tags are normalized to #tag tokens, deduplicated, and appended at the end", () => {
    assertEquals(
        share({
            title: "Reading",
            url: "https://example.com/read",
            quote: "Key insight",
            tags: " #AI, web dev，ai,  灵感 , ##, --- , #design/ui ",
        }),
        {
            title: "Reading",
            body:
                "https://example.com/read\n\n> Key insight\n\n#AI #web-dev #灵感 #design/ui",
        },
    );
});

Deno.test("share: tags respect max count and per-tag length limits", () => {
    const manyTags = Array.from(
        { length: SHARE_MAX_TAGS + 5 },
        (_, i) => `tag${i + 1}`,
    ).join(",");
    const note = share({ title: "T", tags: manyTags });
    const expectedTags = Array.from(
        { length: SHARE_MAX_TAGS },
        (_, i) => `#tag${i + 1}`,
    ).join(" ");
    assertEquals(note, { title: "T", body: expectedTags });

    const longTag = "x".repeat(SHARE_TAG_MAX_LENGTH - 1) + "😀";
    const truncatedTagNote = share({ title: "T", tags: longTag });
    assertEquals(truncatedTagNote, {
        title: "T",
        body: `#${"x".repeat(SHARE_TAG_MAX_LENGTH - 1)}`,
    });
});

Deno.test("share: empty content with only tags or blank quote yields no note", () => {
    assertEquals(share({ quote: "   \n  ", tags: "ai, reading" }), null);
    assertEquals(share({ tags: ",,," }), null);
});
