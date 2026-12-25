import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { splitLeadingEmoji } from "./document-title-icon.ts";

test("splitLeadingEmoji: keeps plain text, numbers, and punctuation intact", () => {
    assertEquals(splitLeadingEmoji("工作日记"), {
        emoji: null,
        text: "工作日记",
    });
    assertEquals(splitLeadingEmoji("AGENTS.md"), {
        emoji: null,
        text: "AGENTS.md",
    });
    assertEquals(splitLeadingEmoji("1"), { emoji: null, text: "1" });
    assertEquals(splitLeadingEmoji("# 标题"), { emoji: null, text: "# 标题" });
    assertEquals(splitLeadingEmoji("© 版权声明"), {
        emoji: null,
        text: "© 版权声明",
    });
    assertEquals(splitLeadingEmoji("® 商标"), { emoji: null, text: "® 商标" });
    assertEquals(splitLeadingEmoji("™ 说明"), { emoji: null, text: "™ 说明" });
    assertEquals(splitLeadingEmoji("↔ 双向"), { emoji: null, text: "↔ 双向" });
    assertEquals(splitLeadingEmoji(""), { emoji: null, text: "" });
});

test("splitLeadingEmoji: extracts single, ZWJ, variation-selector, and flag emoji with remaining text", () => {
    assertEquals(splitLeadingEmoji("🎉 UI Refactor"), {
        emoji: "🎉",
        text: "UI Refactor",
    });
    assertEquals(splitLeadingEmoji("☀️日报"), { emoji: "☀️", text: "日报" });
    assertEquals(splitLeadingEmoji("👨‍💻 架构笔记"), {
        emoji: "👨‍💻",
        text: "架构笔记",
    });
    assertEquals(splitLeadingEmoji("🇨🇳 行程"), {
        emoji: "🇨🇳",
        text: "行程",
    });
});

test("splitLeadingEmoji: does not split emoji-only titles", () => {
    assertEquals(splitLeadingEmoji("🎉"), { emoji: null, text: "🎉" });
    assertEquals(splitLeadingEmoji("☀️   "), { emoji: null, text: "☀️   " });
});
