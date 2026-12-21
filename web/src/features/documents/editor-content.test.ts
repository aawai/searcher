import { assertEquals } from "@std/assert";
import {
    analyzeDocumentMarkdown,
    calculateReadingMinutes,
    countDocumentWords,
    extractDocumentOutline,
} from "./editor-content.ts";

Deno.test("editor-content: formatting preserves word boundaries while blocks separate words", () => {
    const cases: ReadonlyArray<[string, number]> = [
        ["hello**world**", 1],
        ["hello\n\nworld", 2],
        ["hello[world](https://example.com)", 1],
    ];
    for (const [md, expected] of cases) {
        assertEquals(analyzeDocumentMarkdown(md).wordCount, expected);
    }
});

Deno.test("editor-content: empty and whitespace-only content", () => {
    for (const md of ["", "   \n\n  \t  "]) {
        assertEquals(analyzeDocumentMarkdown(md), {
            wordCount: 0,
            readingMinutes: 0,
            outline: [],
        });
    }
});

Deno.test("editor-content: outline extracts H1-H6 with sequential indices and formatting stripped", () => {
    const markdown = [
        "# First Heading",
        "Some introductory text.",
        "## Sub **Bold** and *Italic* Section",
        "Content...",
        "### Level 3 with `code` and [link text](https://example.com)",
        "#### Level 4 Heading",
        "##### Level 5 Heading",
        "###### Level 6 Deep Heading",
    ].join("\n\n");

    assertEquals(analyzeDocumentMarkdown(markdown).outline, [
        { level: 1, text: "First Heading", index: 0 },
        { level: 2, text: "Sub Bold and Italic Section", index: 1 },
        { level: 3, text: "Level 3 with code and link text", index: 2 },
        { level: 4, text: "Level 4 Heading", index: 3 },
        { level: 5, text: "Level 5 Heading", index: 4 },
        { level: 6, text: "Level 6 Deep Heading", index: 5 },
    ]);
});

Deno.test("editor-content: empty or whitespace-only headings fallback to 未命名标题", () => {
    const markdown = [
        "# ",
        "Paragraph 1",
        "##    ",
        "Paragraph 2",
        "### []()",
        "Paragraph 3",
        "#### ** **",
    ].join("\n\n");

    assertEquals(
        extractDocumentOutline(markdown),
        [1, 2, 3, 4].map((level, index) => ({
            level,
            text: "未命名标题",
            index,
        })),
    );
});

Deno.test("editor-content: word count excludes Markdown syntax, comments, and images", () => {
    assertEquals(
        analyzeDocumentMarkdown(
            "**_~~`#`~~_** <!-- pagebreak --> ![Alt image](asset://test-id)",
        ).wordCount,
        0,
    );
    assertEquals(
        analyzeDocumentMarkdown(
            "# 标题\n\n这是 **加粗** 和 *斜体* 以及 [链接说明](https://example.com) 测试。",
        ).wordCount,
        17,
    );
});

Deno.test("editor-content: word count handles CJK characters, English words, and mixed text deterministically", () => {
    const cases: ReadonlyArray<[string, number]> = [
        [
            "Hello, world! It's 100% fine. Don't worry, user-friendly 42 apples.",
            11,
        ],
        ["这是一个关于系统架构的文档。", 13],
        [
            "在 2026 年，React 19 和 Vite 提供了 excellent performance 表现。",
            14,
        ],
    ];
    for (const [text, expected] of cases) {
        assertEquals(countDocumentWords(text), expected);
    }
});

Deno.test("editor-content: reading minutes boundary values", () => {
    const cases: ReadonlyArray<[number, number]> = [
        [0, 0],
        [1, 1],
        [150, 1],
        [300, 1],
        [301, 2],
        [600, 2],
        [601, 3],
    ];
    for (const [words, minutes] of cases) {
        assertEquals(calculateReadingMinutes(words), minutes);
    }
});

Deno.test("editor-content: full document analysis with tables and code blocks", () => {
    const doc = `
# 系统设计文档

这是一篇详细的**技术规范**。

<!-- pagebreak -->

## 模块架构

| 模块名称 | 职责 |
|---|---|
| Core | 核心逻辑 |
| View | 界面呈现 |

\`\`\`typescript
function run() {
    return true;
}
\`\`\`

## 
`;
    const result = analyzeDocumentMarkdown(doc);
    assertEquals(result.outline, [
        { level: 1, text: "系统设计文档", index: 0 },
        { level: 2, text: "模块架构", index: 1 },
        { level: 2, text: "未命名标题", index: 2 },
    ]);
    assertEquals(result.wordCount > 15, true);
    assertEquals(result.readingMinutes >= 1, true);
});

Deno.test("editor-content: handles blockquotes, setext, code fences, escapes, underscores, links, and CJK scripts", () => {
    const markdown = [
        "> # Quoted Heading",
        ">",
        "> > ## Nested Quote Heading",
        "",
        "Setext H1",
        "===",
        "",
        "Setext H2",
        "---",
        "",
        "---",
        "",
        "    # Indented code not a heading",
        "    const y = 2;",
        "",
        "````md",
        "```js",
        "# Fenced not a heading",
        "```",
        "````",
        "",
        "~~~",
        "## Tilde fenced not a heading",
        "~~~",
        "",
        "<!--",
        "# Hidden HTML comment heading",
        "hidden words",
        "-->",
        "",
        "Use `` `foo` ``, snake_case_name, _italic_, **bold**, ~~del~~, and [link **text**](https://example.com).",
        "",
        "See [ref guide][g1] and ![ignored alt](img.png) and <span>inline</span>.",
        "",
        '[g1]: https://example.com "Guide"',
        "",
        "- [x] Done task",
        "- [ ] Todo task",
        "- # List Heading ###",
        "",
        "𠀀 こんにちは カタカナ 안녕하세요 it\u2019s a'b'c",
    ].join("\n");

    const result = analyzeDocumentMarkdown(markdown);
    assertEquals(result.outline, [
        { level: 1, text: "Quoted Heading", index: 0 },
        { level: 2, text: "Nested Quote Heading", index: 1 },
        { level: 1, text: "Setext H1", index: 2 },
        { level: 2, text: "Setext H2", index: 3 },
        { level: 1, text: "List Heading", index: 4 },
    ]);
    assertEquals(
        countDocumentWords("𠀀 こんにちは カタカナ 안녕하세요 it\u2019s a'b'c"),
        1 + 5 + 4 + 5 + 1 + 2,
    );
    assertEquals(
        analyzeDocumentMarkdown("snake_case_name _italic_ hello**world**")
            .wordCount,
        5,
    );
});

Deno.test("editor-content: long document (100k+ chars) deterministic analysis and performance", () => {
    const section = [
        "# 章节标题 **加粗** 与 `code`",
        "",
        "这是一段用于测试长文档分析性能的正文内容，包含 English words, it's 100% deterministic, 以及 [链接文本](https://example.com) 和 **强调** 语法。",
        "",
        "| 列A | 列B |",
        "|---|---|",
        "| Core | 核心逻辑 |",
        "| View | 界面呈现 |",
        "",
        "```ts",
        "function run(x: number) {",
        "    return x * 2;",
        "}",
        "```",
        "",
        "<!-- pagebreak -->",
        "",
    ].join("\n");

    const single = analyzeDocumentMarkdown(section);
    const repeatCount = 425;
    const largeDoc = section.repeat(repeatCount);
    assertEquals(largeDoc.length > 100_000, true);

    const t0 = performance.now();
    const result = analyzeDocumentMarkdown(largeDoc);
    const elapsedMs = performance.now() - t0;

    assertEquals(result.wordCount, single.wordCount * repeatCount);
    assertEquals(
        result.readingMinutes,
        calculateReadingMinutes(result.wordCount),
    );
    assertEquals(result.outline.length, repeatCount);
    assertEquals(result.outline[0], {
        level: 1,
        text: "章节标题 加粗 与 code",
        index: 0,
    });
    assertEquals(result.outline[repeatCount - 1], {
        level: 1,
        text: "章节标题 加粗 与 code",
        index: repeatCount - 1,
    });
    assertEquals(
        elapsedMs < 150,
        true,
        `Expected 100k doc analysis < 150ms, got ${elapsedMs.toFixed(2)}ms`,
    );
});

Deno.test("editor-content: counts adjacent words inside HTML table cells separately", () => {
    const htmlTable =
        "<table><tbody><tr><td>Hello</td><td>World</td></tr><tr><td>Alpha<br />Beta</td><td>Gamma</td></tr></tbody></table>";
    assertEquals(analyzeDocumentMarkdown(htmlTable).wordCount, 5);
});
