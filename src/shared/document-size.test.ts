import { assertEquals, assertMatch } from "@std/assert";
import { test } from "vitest";
import {
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_JSON_MAX_BYTES,
} from "./documents.ts";
import { documentWriteIssue } from "./document-size.ts";

test("document writes limit the serialized Markdown in UTF-16 code units", () => {
    const body = "𠮷".repeat(DOCUMENT_BODY_MAX_LENGTH / 2);
    assertEquals(documentWriteIssue({ body }), null);
    assertMatch(documentWriteIssue({ body: body + "一" }) ?? "", /正文/);
});

test("document JSON accounts for UTF-8 bytes, quotes and control-character escaping", () => {
    const input = {
        body: "\u0000".repeat(DOCUMENT_BODY_MAX_LENGTH),
        extra: '中文"\\',
    };
    const remaining =
        DOCUMENT_JSON_MAX_BYTES -
        new TextEncoder().encode(JSON.stringify(input)).length;
    input.extra += "x".repeat(remaining);
    assertEquals(documentWriteIssue(input), null);
    input.extra += "x";
    assertMatch(documentWriteIssue(input) ?? "", /8 MB/);
});
