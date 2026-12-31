import { test } from "vitest";
import {
    assert,
    assertEquals,
    assertStringIncludes,
} from "@std/assert";
import type { AiModelDto } from "@shared/ai/types.ts";
import {
    buildEditorAiPromptDetail,
    buildTagAndLinkPrompt,
    computeTextDiff,
    extractExistingBodyTagsAndLinks,
    formatTagsAndLinksInsert,
    parseTagAndLinkSuggestions,
    parseTitleSuggestions,
    readPreferredEditorAiModelId,
    resolveEditorAiModel,
    writePreferredEditorAiModelId,
} from "./editor-ai-helpers.ts";

function makeModel(overrides?: Partial<AiModelDto>): AiModelDto {
    return {
        id: "m1",
        providerId: "p1",
        modelId: "deepseek-flash",
        displayName: "DeepSeek Flash",
        enabled: true,
        visibleToUsers: true,
        isDefault: false,
        supportsText: true,
        supportsStreaming: true,
        fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
        supportsVision: false,
        supportsTools: false,
        supportsReasoning: false,
        providerEnabled: true,
        ...overrides,
    } as AiModelDto;
}

test("editor-ai-helpers: model preference storage and fallback resolution", () => {
    const store = new Map<string, string>();
    const fakeStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
            store.set(k, v);
        },
    } as unknown as Storage;

    const m1 = makeModel({ id: "m1", isDefault: true });
    const m2 = makeModel({ id: "m2", displayName: "Pro" });

    assertEquals(readPreferredEditorAiModelId(fakeStorage, "u1"), null);
    writePreferredEditorAiModelId(fakeStorage, "u1", "m2");
    assertEquals(readPreferredEditorAiModelId(fakeStorage, "u1"), "m2");

    assertEquals(resolveEditorAiModel([m1, m2], "m2")?.id, "m2");
    assertEquals(resolveEditorAiModel([m1], ""), null);
    assertEquals(resolveEditorAiModel([m1], undefined), m1);
    assertEquals(resolveEditorAiModel([m2], undefined, true), null);
    assertEquals(resolveEditorAiModel([m2], "m2", true), m2);
    // A removed target must not silently redirect the document.
    assertEquals(resolveEditorAiModel([m1], "m2"), null);
    assertEquals(resolveEditorAiModel([], "m2"), null);
});

test("editor-ai-helpers: selection prompt includes surrounding read-only context and long note preserves outline", () => {
    const sel = buildEditorAiPromptDetail("润色", {
        selectedText: "目标句子",
        noteTitle: "系统架构",
        noteBody: "前文背景 目标句子 后文结论",
        beforeSelection: "前文背景",
        afterSelection: "后文结论",
    });
    assertEquals(sel.truncated, false);
    assertStringIncludes(sel.prompt, "<note_context>");
    assertStringIncludes(sel.prompt, "文档标题：系统架构");
    assertStringIncludes(sel.prompt, "前文背景");
    assertStringIncludes(sel.prompt, "后文结论");
    assertStringIncludes(sel.prompt, "<target_selection>\n目标句子");

    const longBody = "A".repeat(400) + "【光标附近重点】" + "B".repeat(400);
    const full = buildEditorAiPromptDetail(
        "总结",
        {
            selectedText: "",
            noteTitle: "长文笔记",
            noteBody: longBody,
            outline: [{ level: 1, text: "总览" }, { level: 2, text: "核心设计" }],
            cursorOffset: 405,
        },
        120,
    );
    assertEquals(full.truncated, true);
    assertStringIncludes(full.prompt, "# 总览");
    assertStringIncludes(full.prompt, "## 核心设计");
    assertStringIncludes(full.prompt, "【光标附近重点】");
    assertStringIncludes(full.prompt, "[内容已截断，仅包含前 120 字符]");
});

test("editor-ai-helpers: computeTextDiff produces accurate CJK/word diff and handles large text fallback", () => {
    const diff = computeTextDiff("今天天气不错，适合出门散步。", "今天天气很好，非常适合出门散步！");
    assert(diff.some((s) => s.type === "delete" && s.text.includes("不错")));
    assert(diff.some((s) => s.type === "insert" && s.text.includes("很好")));
    assert(diff.some((s) => s.type === "equal" && s.text.includes("今天天气")));

    const reconstructedOld = diff.filter((s) => s.type !== "insert").map((s) =>
        s.text
    ).join("");
    const reconstructedNew = diff.filter((s) => s.type !== "delete").map((s) =>
        s.text
    ).join("");
    assertEquals(reconstructedOld, "今天天气不错，适合出门散步。");
    assertEquals(reconstructedNew, "今天天气很好，非常适合出门散步！");

    // Large text (>800 tokens) falls back cleanly without slow O(N^2)
    const bigA = "line1\n" + "字".repeat(900) + "\nline3";
    const bigB = "line1\n" + "字".repeat(900) + "\nline4";
    const bigDiff = computeTextDiff(bigA, bigB);
    assert(bigDiff.some((s) => s.type === "delete" && s.text === "line3"));
    assert(bigDiff.some((s) => s.type === "insert" && s.text === "line4"));
});

test("editor-ai-helpers: parseTitleSuggestions handles JSON, fenced JSON, and numbered lists", () => {
    assertEquals(
        parseTitleSuggestions('```json\n["标题一", "标题二", "标题三", "多余四"]\n```'),
        ["标题一", "标题二", "标题三"],
    );
    assertEquals(
        parseTitleSuggestions("1. 「架构升级总结」\n2. ## 架构复盘\n3. 架构复盘"),
        ["架构升级总结", "架构复盘"],
    );
});

test("editor-ai-helpers: parseTagAndLinkSuggestions enforces tag rules, deduplicates body items, and blocks hallucinated wikilinks", () => {
    const existing = extractExistingBodyTagsAndLinks(
        "已有 #架构 和 [[已有引用]]，代码块 `#忽略` 不计",
    );
    assertEquals(existing.tags, ["架构"]);
    assertEquals(existing.links, ["已有引用"]);

    const prompt = buildTagAndLinkPrompt(
        {
            selectedText: "",
            noteTitle: "当前笔记",
            noteBody: "正文内容",
        },
        {
            knownTags: ["架构", "前端"],
            knownNoteTitles: ["设计规范", "前端性能"],
        },
    );
    assertStringIncludes(prompt.prompt, "[[设计规范]]");

    const parsed = parseTagAndLinkSuggestions(
        '```json\n{"tags":["#架构","#前端","12345","bad//tag","新主题"],"links":["当前笔记","已有引用","设计规范","不存在的幻觉笔记"]}\n```',
        {
            existingBodyTags: existing.tags,
            existingBodyLinks: existing.links,
            knownTags: ["架构", "前端"],
            knownNoteTitles: ["当前笔记", "已有引用", "设计规范", "前端性能"],
            currentNoteTitle: "当前笔记",
        },
    );

    assertEquals(parsed.tags, [
        { value: "前端", isExisting: true },
        { value: "新主题", isExisting: false },
    ]);
    assertEquals(parsed.links, [{ title: "设计规范" }]);
    assertEquals(
        formatTagsAndLinksInsert(["前端", "新主题"], ["设计规范"]),
        "#前端 #新主题\n相关文档：[[设计规范]]",
    );
});
