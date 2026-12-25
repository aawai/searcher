import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    analyzeNoteBody,
    highlightNoteText,
    noteSearchPreview,
} from "./note-summary.ts";
import { noteListSnippet } from "./note-list-snippet.ts";

test("Notes readable summaries preserve link text, code and lists but not HTML or URLs", () => {
    assertEquals(
        analyzeNoteBody(
            "# 标题\n\n**粗体** 与 [文字](https://hidden.example)\n\n- 项目\n- `code`\n\n<script>alert(1)</script>\n\n![图片](https://image.example)",
        ),
        "标题 粗体 与 文字 项目 code 图片",
    );
    assertEquals(analyzeNoteBody("<script>danger()</script>"), "");
});

test("Notes source-only queries remain visible and Unicode snippets keep whole code points", () => {
    const body = "[显示文字](https://hidden.example)";
    assertEquals(
        noteSearchPreview(body, analyzeNoteBody(body), "hidden").sourceOnly,
        true,
    );
    assertEquals(noteSearchPreview("", "", "").text, "空白文档");
    const prefix = "🙂".repeat(30);
    const full = prefix + "命中" + "界".repeat(80);
    assertEquals(
        noteSearchPreview(full, full, "命中").text,
        "…" + "🙂".repeat(20) + "命中" + "界".repeat(60) + "…",
    );
    assertEquals(highlightNoteText("a [.*] b", "[.*]"), [
        { text: "a ", match: false },
        { text: "[.*]", match: true },
        { text: " b", match: false },
    ]);
});

test("untitled notes do not repeat the derived title in the list snippet", () => {
    const cases: ReadonlyArray<
        [string | null, string, string, string]
    > = [
        [null, "少一点干扰，多一点专注。", "少一点干扰，多一点专注。", ""],
        ["  ", "周会", "周会 讨论排期与风险", "讨论排期与风险"],
        ["周会", "周会", "周会 讨论排期与风险", "周会 讨论排期与风险"],
        [null, "标题", "其他内容", "其他内容"],
    ];
    for (const [title, displayTitle, snippet, expected] of cases) {
        assertEquals(
            noteListSnippet({ title, displayTitle, snippet }),
            expected,
        );
    }
});
