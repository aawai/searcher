import { test } from "vitest";
import { assertEquals, assertNotEquals } from "@std/assert";
import {
    collectRichTableAssetIds,
    extractRichTableCellTexts,
    extractRichTablePlainText,
    needsRichTableHtml,
    normalizeTableColWidth,
    parseSafeRichTableHtml,
    type RichTableAst,
    serializeRichTableHtml,
} from "./rich-table.ts";

test("rich-table: needsRichTableHtml stays false for standard GFM tables and true for spans/widths/header changes", () => {
    const plain: RichTableAst = {
        colWidths: [],
        rows: [
            {
                cells: [
                    {
                        isHeader: true,
                        colspan: 1,
                        rowspan: 1,
                        align: "left",
                        inline: [{ type: "text", value: "A" }],
                    },
                    {
                        isHeader: true,
                        colspan: 1,
                        rowspan: 1,
                        align: "right",
                        inline: [{ type: "text", value: "B" }],
                    },
                ],
            },
            {
                cells: [
                    {
                        isHeader: false,
                        colspan: 1,
                        rowspan: 1,
                        align: "left",
                        inline: [{ type: "text", value: "1" }],
                    },
                    {
                        isHeader: false,
                        colspan: 1,
                        rowspan: 1,
                        align: "right",
                        inline: [{ type: "text", value: "2" }],
                    },
                ],
            },
        ],
    };
    assertEquals(needsRichTableHtml(plain), false);

    // Custom col width requires HTML
    assertEquals(
        needsRichTableHtml({ ...plain, colWidths: [180, null] }),
        true,
    );
    // Single row requires HTML
    assertEquals(
        needsRichTableHtml({ ...plain, rows: [plain.rows[0]] }),
        true,
    );
    // Row header (left column th) requires HTML
    assertEquals(
        needsRichTableHtml({
            colWidths: [],
            rows: [
                plain.rows[0],
                {
                    cells: [
                        { ...plain.rows[1].cells[0], isHeader: true },
                        plain.rows[1].cells[1],
                    ],
                },
            ],
        }),
        true,
    );
    // Span requires HTML
    assertEquals(
        needsRichTableHtml({
            colWidths: [],
            rows: [
                { cells: [{ ...plain.rows[0].cells[0], colspan: 2 }] },
                plain.rows[1],
            ],
        }),
        true,
    );
});

test("rich-table: round-trips spans, colgroup widths, scope, inline formatting, and asset:// images", () => {
    const ast: RichTableAst = {
        colWidths: [180, null, 240],
        rows: [
            {
                cells: [
                    {
                        isHeader: true,
                        colspan: 2,
                        rowspan: 1,
                        align: "center",
                        inline: [{ type: "text", value: "合并表头" }],
                    },
                    {
                        isHeader: true,
                        colspan: 1,
                        rowspan: 1,
                        align: "right",
                        inline: [{ type: "text", value: "备注" }],
                    },
                ],
            },
            {
                cells: [
                    {
                        isHeader: true,
                        colspan: 1,
                        rowspan: 2,
                        align: "left",
                        inline: [{ type: "text", value: "分组" }],
                    },
                    {
                        isHeader: false,
                        colspan: 1,
                        rowspan: 1,
                        align: null,
                        inline: [
                            {
                                type: "strong",
                                children: [{ type: "text", value: "粗体" }],
                            },
                            { type: "text", value: " " },
                            {
                                type: "emphasis",
                                children: [{ type: "text", value: "斜体" }],
                            },
                            { type: "text", value: " " },
                            {
                                type: "delete",
                                children: [{ type: "text", value: "删除" }],
                            },
                            { type: "text", value: " " },
                            { type: "inlineCode", value: "x = 1" },
                        ],
                    },
                    {
                        isHeader: false,
                        colspan: 1,
                        rowspan: 1,
                        align: null,
                        inline: [
                            {
                                type: "link",
                                href: "https://example.com",
                                title: "示例",
                                children: [{ type: "text", value: "官网" }],
                            },
                            { type: "hardBreak" },
                            {
                                type: "textStyle",
                                color: "#dc2626",
                                backgroundColor: "#fef08a",
                                children: [{ type: "text", value: "重点" }],
                            },
                        ],
                    },
                ],
            },
            {
                cells: [
                    {
                        isHeader: false,
                        colspan: 2,
                        rowspan: 1,
                        align: "left",
                        inline: [
                            {
                                type: "image",
                                src: "asset://img-table-1",
                                alt: "示意图",
                                width: "320",
                            },
                        ],
                    },
                ],
            },
        ],
    };

    const html = serializeRichTableHtml(ast);
    assertEquals(
        html.includes(
            '<col style="width: 180px" /><col /><col style="width: 240px" />',
        ),
        true,
    );
    assertEquals(html.includes('scope="colgroup"'), true);
    assertEquals(html.includes('scope="col"'), true);
    assertEquals(html.includes('scope="rowgroup"'), true);
    assertEquals(html.includes('src="asset://img-table-1"'), true);
    assertEquals(html.includes('width="320"'), true);

    const parsed = parseSafeRichTableHtml(html);
    assertNotEquals(parsed, null);
    assertEquals(parsed!.colWidths, [180, null, 240]);
    assertEquals(parsed!.rows.length, 3);
    assertEquals(parsed!.rows[0].cells[0].colspan, 2);
    assertEquals(parsed!.rows[1].cells[0].rowspan, 2);
    assertEquals(collectRichTableAssetIds(parsed!), new Set(["img-table-1"]));
    assertEquals(
        extractRichTablePlainText(parsed!),
        "合并表头 备注\n分组 粗体 斜体 删除 x = 1 官网 重点\n示意图",
    );
    assertEquals(extractRichTableCellTexts(parsed!), [
        "合并表头",
        "备注",
        "分组",
        "粗体 斜体 删除",
        "官网 重点",
    ]);
});

test("rich-table: strips XSS payloads and clamps unsafe widths/spans", () => {
    const evil = `
<table>
<colgroup><col style="width: 12px" /><col style="width: 9999px" /></colgroup>
<tbody>
<tr onclick="alert(1)">
  <th colspan="999" rowspan="500" style="text-align: center; background: url(javascript:alert(1))">
    <script>alert('xss')</script>安全标题
  </th>
</tr>
<tr>
  <td onerror="alert(2)">
    <a href="javascript:alert(1)">坏链接</a>
    <img src="javascript:alert(2)" onerror="alert(3)" />
    <span style="color: #f00; position: fixed">红字</span>
    <svg onload="alert(4)"><script>bad()</script></svg>
  </td>
</tr>
</tbody>
</table>`;

    const parsed = parseSafeRichTableHtml(evil);
    assertNotEquals(parsed, null);
    assertEquals(parsed!.colWidths.slice(0, 2), [48, 960]);
    assertEquals(parsed!.colWidths.length, 51);
    assertEquals(parsed!.rows[0].cells[0].colspan, 50);
    assertEquals(parsed!.rows[0].cells[0].rowspan, 200);
    assertEquals(parsed!.rows[0].cells[0].align, "center");

    const serialized = serializeRichTableHtml(parsed!);
    assertEquals(serialized.includes("script"), false);
    assertEquals(serialized.includes("javascript:"), false);
    assertEquals(serialized.includes("onclick"), false);
    assertEquals(serialized.includes("onerror"), false);
    assertEquals(serialized.includes("onload"), false);
    assertEquals(serialized.includes("position:"), false);
    assertEquals(serialized.includes("svg"), false);
    assertEquals(serialized.includes("安全标题"), true);
    assertEquals(serialized.includes("坏链接"), true);
    assertEquals(serialized.includes("color: #ff0000"), true);
});

test("rich-table: rejects non-table HTML and normalizes column widths", () => {
    assertEquals(parseSafeRichTableHtml("<div>hello</div>"), null);
    assertEquals(
        parseSafeRichTableHtml(
            "<table><tr><td>a</td></tr></table><p>extra</p>",
        ),
        null,
    );
    assertEquals(parseSafeRichTableHtml("<table></table>"), null);
    assertEquals(normalizeTableColWidth("12px"), 48);
    assertEquals(normalizeTableColWidth("120.6px"), 121);
    assertEquals(normalizeTableColWidth(2400), 960);
    assertEquals(normalizeTableColWidth("auto"), null);
});
