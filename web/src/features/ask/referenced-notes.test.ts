import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { legacyMentionFixture } from "./test-helpers.ts";
import {
    buildReferencedNotesMessage,
    parseReferencedNotesMessage,
} from "@shared/ai/referenced-notes.ts";

test("referenced-notes: parses protocol header, preserves Markdown --- dividers, and round-trips losslessly", () => {
    const original = legacyMentionFixture(
        [
            {
                id: "doc-1",
                title: "架构笔记",
                body: "第一段\n\n---\n\n第二段（包含 Markdown 分割线）",
                truncated: false,
            },
            {
                id: "doc-2",
                title: "超长调研",
                body: "核心摘录内容",
                truncated: true,
            },
        ],
        "请总结这两篇笔记的差异，并保留 <referenced_notes> 示例说明。",
    );

    const parsed = parseReferencedNotesMessage(original);
    assertEquals(parsed.hasReferencedNotes, true);
    assertEquals(parsed.notes.length, 2);
    assertEquals(parsed.notes[0].title, "架构笔记");
    assertEquals(
        parsed.notes[0].body,
        "第一段\n\n---\n\n第二段（包含 Markdown 分割线）",
    );
    assertEquals(parsed.notes[0].truncated, false);
    assertEquals(parsed.notes[1].title, "超长调研");
    assertEquals(parsed.notes[1].body, "核心摘录内容");
    assertEquals(parsed.notes[1].truncated, true);
    assertEquals(
        parsed.userText,
        "请总结这两篇笔记的差异，并保留 <referenced_notes> 示例说明。",
    );

    // Lossless round-trip
    assertEquals(
        buildReferencedNotesMessage(parsed.notes, parsed.userText),
        original,
    );

    // Removing first note renumbers remaining note cleanly while keeping its body & truncation suffix
    const afterRemovingFirst = buildReferencedNotesMessage(
        [parsed.notes[1]],
        "只看这一篇即可",
    );
    const reparsed = parseReferencedNotesMessage(afterRemovingFirst);
    assertEquals(reparsed.hasReferencedNotes, true);
    assertEquals(reparsed.notes.length, 1);
    assertEquals(reparsed.notes[0].index, 1);
    assertEquals(reparsed.notes[0].title, "超长调研");
    assertEquals(reparsed.notes[0].truncated, true);
    assertEquals(reparsed.userText, "只看这一篇即可");

    // Removing all notes returns plain edited user question
    assertEquals(
        buildReferencedNotesMessage([], "  纯文本追问  "),
        "纯文本追问",
    );
});

test("referenced-notes: never strips ordinary messages that mention <referenced_notes>", () => {
    const samples = [
        "普通问题，没有任何引用",
        "请问 <referenced_notes>\n[引用笔记 1] 示例\n正文\n</referenced_notes> 是什么协议？",
        "<referenced_notes>\n这里不是协议头\n</referenced_notes>\n\n后续内容",
        "<referenced_notes>\n[引用笔记 2] 序号错误\n正文\n</referenced_notes>\n\n后续",
        "<referenced_notes>\n[引用笔记 1] 未闭合的标签\n正文内容",
        " <referenced_notes>\n[引用笔记 1] 前面有空格\n正文\n</referenced_notes>\n\n问题",
    ];

    for (const sample of samples) {
        const parsed = parseReferencedNotesMessage(sample);
        assertEquals(parsed.hasReferencedNotes, false);
        assertEquals(parsed.notes, []);
        assertEquals(parsed.userText, sample);
    }
});

test("referenced-notes: handles note-only payload without trailing question", () => {
    const onlyNotes = legacyMentionFixture(
        [{ id: "n1", title: "会议纪要", body: "要点一", truncated: false }],
        "",
    );
    const parsed = parseReferencedNotesMessage(onlyNotes);
    assertEquals(parsed.hasReferencedNotes, true);
    assertEquals(parsed.notes.length, 1);
    assertEquals(parsed.userText, "");
    assertEquals(buildReferencedNotesMessage(parsed.notes, ""), onlyNotes);
});
