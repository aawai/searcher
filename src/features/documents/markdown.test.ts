import { assertEquals } from "@std/assert";
import {
    countOpenTasks,
    documentAssetReferences,
    documentDisplayTitle,
    documentPlainText,
    documentSnippet,
} from "./markdown.ts";

Deno.test("countOpenTasks 统计嵌套及有序列表待办并忽略已勾选与代码块", () => {
    for (
        const [md, expected] of [
            ["", 0],
            ["- [ ] 待办\n- [x] 完成\n- 普通列表", 1],
            ["- [ ] 父任务\n  - [ ] 子任务\n  - [x] 完成", 2],
            ["1. [ ] 有序任务\n2. [x] 完成", 1],
            ["```md\n- [ ] 示例\n```\n\n    - [ ] 缩进代码", 0],
        ] as const
    ) {
        assertEquals(countOpenTasks(md), expected);
    }
});

Deno.test("documentDisplayTitle preserves explicit title precedence and first-block fallback boundary", () => {
    for (
        const [title, body, expected] of [
            [" Explicit ", "# Heading", "Explicit"],
            [null, "# Nullable title", "Nullable title"],
            [null, "", "无标题笔记"],
            [
                "",
                "First **paragraph**.\n\nSecond paragraph.",
                "First paragraph.",
            ],
            ["", "# " + "字".repeat(101), "字".repeat(100)],
            ["", "```\nOnly code\n```\n\n<!-- pagebreak -->", "无标题笔记"],
        ] as const
    ) {
        assertEquals(documentDisplayTitle(title, body), expected);
    }
});

Deno.test("documentPlainText - extracts headers, formatting, lists, tables, code and strips HTML", () => {
    const cases: [string, string][] = [
        [
            "# Title\n## Subtitle\n\nThis is **bold**, *italic*, ~~strikethrough~~, and [a link](https://example.com).\n",
            "Title\nSubtitle\nThis is bold, italic, strikethrough, and a link.",
        ],
        [
            `Hello <script>alert('xss')</script> world! <div class="box">Inside box</div>`,
            "Hello alert('xss') world! Inside box",
        ],
        [
            "> Blockquote line\n\n- Item 1\n- Item 2\n\n| Header A | Header B |\n| --- | --- |\n| Cell 1 | Cell 2 |\n\n```ts\nconst answer = 42;\n```\n",
            "Blockquote line\nItem 1\nItem 2\nHeader A\nHeader B\nCell 1\nCell 2\nconst answer = 42;",
        ],
    ];
    for (const [md, expected] of cases) {
        assertEquals(documentPlainText(md), expected);
    }
});

Deno.test("documentSnippet - normalizes whitespace, respects maxLength, and handles empty input", () => {
    const md =
        "# Document Heading\n\nFirst paragraph with lots of words that describe something very interesting.\n\nSecond paragraph with more details.\n";
    const snippet = documentSnippet(md, 50);
    assertEquals(snippet.length <= 50, true);
    assertEquals(snippet.includes("\n"), false);
    assertEquals(snippet.startsWith("Document Heading First paragraph"), true);
    assertEquals(documentSnippet(""), "");
    assertEquals(documentSnippet("   \n\n  "), "");
});

Deno.test("documentSnippet - guarantees no raw HTML syntax or comment pagebreak", () => {
    const md = [
        "# Document with Breaks and Markup",
        "First paragraph content before the page break.",
        "<!-- pagebreak -->",
        'Second paragraph with <!-- page-break --> inline break and <span class="tag">highlighted</span> details.',
        "<!--\npagebreak\n-->",
        '<div class="card"><p>Card body paragraph</p></div>',
        "<!-- note: a > b arrow comment -->",
        "<style>.secret-class { display: none; }</style>",
        '<script>console.log("unwanted snippet script");</script>',
        '<custom-tag attribute="value">Inside custom tag</custom-tag>',
    ].join("\n\n");

    const snippet = documentSnippet(md, 500);
    const present = [
        "First paragraph content",
        "Second paragraph with",
        "highlighted details",
        "Card body paragraph",
        "Inside custom tag",
    ];
    const absent = [
        "<!--",
        "-->",
        "pagebreak",
        "page-break",
        "<span",
        "</span>",
        "<div",
        "</div>",
        "<p>",
        "</p>",
        "<custom-tag",
        "secret-class",
        "unwanted snippet script",
    ];
    for (const s of present) assertEquals(snippet.includes(s), true);
    for (const s of absent) assertEquals(snippet.includes(s), false);
});

Deno.test("documentPlainText and documentSnippet - preserve image reference alt text and exclude definition syntax", () => {
    const md = [
        "# Documentation",
        "![System Architecture][arch-diag]\n![Database Schema][db-diag]",
        '[arch-diag]: asset://arch-uuid-101 "Architecture Diagram"\n[db-diag]: asset://db-uuid-102',
    ].join("\n\n");

    for (const out of [documentPlainText(md), documentSnippet(md)]) {
        for (const s of ["System Architecture", "Database Schema"]) {
            assertEquals(out.includes(s), true);
        }
        for (const s of ["arch-uuid-101", "db-uuid-102", "[arch-diag]:"]) {
            assertEquals(out.includes(s), false);
        }
    }
});

Deno.test("documentAssetReferences - extracts direct/ref/case-insensitive/nested images and attachment links while ignoring code/text", () => {
    const cases: [string, string[]][] = [
        [
            [
                "# Title",
                '![Direct 1](asset://uuid-101)\n![Direct 2](asset://uuid-102 "Hover Title")',
                "![Ref Image][fig-a]\n![Collapsed Image][fig-b]\n![fig-b][]",
                "[fig-a]: asset://uuid-201\n[fig-b]: asset://uuid-202",
            ].join("\n\n"),
            ["uuid-101", "uuid-102", "uuid-201", "uuid-202"],
        ],
        [
            [
                "Text mentioning asset://uuid-text directly.",
                '```ts\nconst img = "asset://uuid-code-block";\n```',
                "Inline code `asset://uuid-inline-code`.",
                "Standard link: [Click here](asset://uuid-link)\nReference link: [Click ref][link-ref]",
                '[Attachment card](asset://uuid-att "attachment")',
                "[link-ref]: asset://uuid-link-def\nExternal image: ![External](https://example.com/pic.png)",
            ].join("\n\n"),
            ["uuid-link", "uuid-att", "uuid-link-def"],
        ],
        [
            "![My Image][MY-FIG]\n\n[my-fig]: asset://case-insensitive-id",
            ["case-insensitive-id"],
        ],
        [
            [
                "# Nested Content",
                "> Blockquote with shortcut image:\n> ![shortcut-fig]",
                "* List item with full reference:\n    * ![Nested Image][nested-def]",
                "```markdown\n![fake image in code](asset://fake-code-uuid)\n[fake-def]: asset://fake-code-uuid-2\n```",
                "And inline code: `![inline fake](asset://fake-inline-uuid)`",
                "[shortcut-fig]: asset://shortcut-uuid-301\n[nested-def]: asset://nested-uuid-302",
            ].join("\n\n"),
            ["shortcut-uuid-301", "nested-uuid-302"],
        ],
        [
            [
                '<table><tbody><tr><th scope="col">Col</th></tr><tr><td><img src="asset://rich-table-img-1" alt="cell" width="240" /></td></tr></tbody></table>',
                '<img src="asset://standalone-img-2" alt="solo" width="300">',
                '```html\n<img src="asset://code-block-ignored" />\n```',
            ].join("\n\n"),
            ["rich-table-img-1", "standalone-img-2"],
        ],
    ];
    for (const [md, expected] of cases) {
        assertEquals(documentAssetReferences(md), new Set(expected));
    }
});

Deno.test("documentPlainText and documentSnippet - separate adjacent rich HTML table cells cleanly", () => {
    const htmlTable = [
        "<table>",
        '<tbody><tr><th colspan="2">Summary</th></tr>',
        "<tr><td>Hello</td><td>World</td></tr>",
        "</tbody></table>",
    ].join("\n");
    assertEquals(documentPlainText(htmlTable), "Summary\nHello World");
    assertEquals(documentSnippet(htmlTable), "Summary Hello World");
});
