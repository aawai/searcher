import { test } from "vitest";
import {
    assertEquals,
    assertRejects,
    assertStringIncludes,
} from "@std/assert";
import * as fflate from "fflate";
import {
    formatDocumentParseError,
    isParseableDocumentFile,
    parseDocumentBytesToMarkdown,
    shouldIdlePreloadDocumentParser,
} from "./document-parser.ts";

const enc = (s: string) => new TextEncoder().encode(s);

function buildSampleDocxBytes(): Uint8Array {
    return fflate.zipSync({
        "[Content_Types].xml": enc(
            `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
        ),
        "_rels/.rels": enc(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
        ),
        "word/document.xml": enc(
            `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>季度技术复盘</w:t></w:r></w:p><w:p><w:r><w:t>支持</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>加粗重点</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>指标</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>数值</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>延迟</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12ms</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`,
        ),
    });
}

function buildSampleXlsxBytes(): Uint8Array {
    return fflate.zipSync({
        "[Content_Types].xml": enc(
            `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
        ),
        "_rels/.rels": enc(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        ),
        "xl/workbook.xml": enc(
            `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="销售汇总" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        ),
        "xl/_rels/workbook.xml.rels": enc(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
        ),
        "xl/worksheets/sheet1.xml": enc(
            `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>城市</t></is></c><c r="B1" t="inlineStr"><is><t>温度</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>深圳</t></is></c><c r="B2"><v>22</v></c></row></sheetData></worksheet>`,
        ),
    });
}

function buildMinimalPdfBytes(streamBody: string, withFont: boolean): Uint8Array {
    const parts = [
        "%PDF-1.4\n",
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        withFont
            ? "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n"
            : "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n",
        `4 0 obj\n<< /Length ${streamBody.length} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
        ...(withFont
            ? ["5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"]
            : []),
    ];
    let pdf = "";
    const offsets: number[] = [];
    for (let i = 0; i < parts.length; i++) {
        if (i > 0) offsets.push(pdf.length);
        pdf += parts[i];
    }
    const xrefOffset = pdf.length;
    const count = parts.length;
    pdf += `xref\n0 ${count}\n0000000000 65535 f \n` +
        offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
    pdf += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return enc(pdf);
}

test("document-parser: classifies Office/PDF/EPUB/RTF as parseable while keeping CSV/code/images separate", () => {
    for (
        const [name, type] of [
            ["report.pdf", "application/pdf"],
            ["spec.docx", ""],
            ["budget.xlsx", ""],
            ["slides.pptx", ""],
            ["book.epub", "application/epub+zip"],
            ["memo.rtf", "application/rtf"],
        ] as const
    ) {
        assertEquals(isParseableDocumentFile({ name, type }), true);
    }

    for (
        const [name, type] of [
            ["data.csv", "text/csv"],
            ["index.ts", "video/mp2t"],
            ["photo.png", "image/png"],
            ["archive.zip", "application/zip"],
        ] as const
    ) {
        assertEquals(isParseableDocumentFile({ name, type }), false);
    }
});

test("document-parser: parses Chinese DOCX, XLSX, and text PDF via @firecrawl/anydoc-wasm and localizes errors", async () => {
    const docxMd = await parseDocumentBytesToMarkdown(
        buildSampleDocxBytes(),
        "review.docx",
    );
    assertStringIncludes(docxMd, "季度技术复盘");
    assertStringIncludes(docxMd, "**加粗重点**");
    assertStringIncludes(docxMd, "| 指标 | 数值 |");
    assertStringIncludes(docxMd, "| 延迟 | 12ms |");

    const xlsxMd = await parseDocumentBytesToMarkdown(
        buildSampleXlsxBytes(),
        "weather.xlsx",
    );
    assertStringIncludes(xlsxMd, "| 城市 | 温度 |");
    assertStringIncludes(xlsxMd, "| 深圳 | 22 |");

    const textPdfBytes = buildMinimalPdfBytes(
        [
            "BT /F1 14 Tf 72 740 Td (Quarterly Engineering Review 2026) Tj",
            "0 -24 Td (This PDF contains real selectable text across multiple paragraphs.) Tj",
            "0 -24 Td (Latency dropped from 120ms to 18ms after switching to Rust WASM.) Tj",
            "0 -24 Td (All unit tests and architecture checks passed with zero regressions.) Tj ET",
        ].join("\n"),
        true,
    );
    const pdfMd = await parseDocumentBytesToMarkdown(textPdfBytes, "report.pdf");
    assertStringIncludes(pdfMd, "Quarterly Engineering Review 2026");

    // Scanned/image-only PDF triggers localized needsOcr message
    const scannedPdfBytes = buildMinimalPdfBytes("q 100 0 0 100 0 0 cm Q", false);
    await assertRejects(
        () => parseDocumentBytesToMarkdown(scannedPdfBytes, "scan.pdf"),
        Error,
        "扫描件或纯图片",
    );

    // Corrupt PDF triggers localized malformed message
    await assertRejects(
        () =>
            parseDocumentBytesToMarkdown(
                enc("%PDF-1.7\ncorrupted bytes"),
                "broken.pdf",
            ),
        Error,
        "文件损坏或格式不完整",
    );

    assertStringIncludes(
        formatDocumentParseError({ code: "encrypted" }, "secret.pdf"),
        "已加密",
    );
    assertStringIncludes(
        formatDocumentParseError({ code: "resourceLimit" }, "giant.docx"),
        "安全解析上限",
    );
    assertEquals(
        formatDocumentParseError({ code: "engineLoad" }, "report.pdf"),
        "文档解析引擎加载失败，请刷新页面后重试",
    );
});

test("document-parser: shouldIdlePreloadDocumentParser skips saveData and 2g connections", () => {
    assertEquals(shouldIdlePreloadDocumentParser({ saveData: true }), false);
    assertEquals(
        shouldIdlePreloadDocumentParser({ effectiveType: "slow-2g" }),
        false,
    );
    assertEquals(
        shouldIdlePreloadDocumentParser({ effectiveType: "2g" }),
        false,
    );
    assertEquals(
        shouldIdlePreloadDocumentParser({
            saveData: false,
            effectiveType: "4g",
        }),
        true,
    );
    assertEquals(shouldIdlePreloadDocumentParser(null), true);
});

test("document-parser: parses Excel 2003 XML SpreadsheetML and HTML-table .xls without invoking anydoc-wasm", async () => {
    const spreadsheetMl = enc(
        `\uFEFF<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">` +
            `<Worksheet ss:Name="运单明细"><Table>` +
            `<Row><Cell><Data ss:Type="String">运单号</Data></Cell><Cell><Data ss:Type="String">金额 | 元</Data></Cell><Cell ss:Index="4"><Data ss:Type="String">备注</Data></Cell></Row>` +
            `<Row><Cell ss:MergeAcross="1"><Data ss:Type="String">A&amp;B</Data></Cell><Cell ss:Index="4"><Data ss:Type="String">完成</Data></Cell></Row>` +
            `</Table></Worksheet>` +
            `<Worksheet ss:Name="汇总"><Table>` +
            `<Row><Cell><Data ss:Type="String">总计</Data></Cell><Cell><Data ss:Type="Number">100</Data></Cell></Row>` +
            `</Table></Worksheet></Workbook>`,
    );

    const xmlMd = await parseDocumentBytesToMarkdown(
        spreadsheetMl,
        "report.xls",
    );
    assertStringIncludes(xmlMd, "## 运单明细");
    assertStringIncludes(xmlMd, "| 运单号 | 金额 \\| 元 |  | 备注 |");
    assertStringIncludes(xmlMd, "| A&B |  |  | 完成 |");
    assertStringIncludes(xmlMd, "## 汇总");
    assertStringIncludes(xmlMd, "| 总计 | 100 |");

    const htmlXls = enc(
        `<html><head><style>td{color:red}</style><script>alert(1)</script></head>` +
            `<body><table><tr><th>项目</th><th>数量</th></tr><tr><td>A</td><td>12</td></tr></table></body></html>`,
    );
    const htmlMd = await parseDocumentBytesToMarkdown(htmlXls, "export.xls");
    assertStringIncludes(htmlMd, "| 项目 | 数量 |");
    assertStringIncludes(htmlMd, "| A | 12 |");
    assertEquals(htmlMd.includes("alert"), false);
    assertEquals(htmlMd.includes("color:red"), false);

    // Corrupt binary .xls still falls through to anydoc-wasm and rejects cleanly
    await assertRejects(
        () =>
            parseDocumentBytesToMarkdown(
                new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0x00, 0x01, 0x02]),
                "broken.xls",
            ),
        Error,
    );
});

test("document-parser: legacy Office parser enforces bounds, handles invalid entities, > in formulas, nested tables, and spaced closing tags", async () => {
    // Huge ss:Index / ss:MergeAcross must not OOM; out-of-range entity must not throw RangeError
    const adversarial = enc(
        `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">` +
            `<Worksheet ss:Name="S"><Table>` +
            `<Row><Cell ss:Formula="=IF(A1>0,1,0)" ss:Index="2"><Data ss:Type="String">ok &#9999999; &#x110000; &#38;lt;</Data></Cell><Cell ss:Index="100000000"><Data ss:Type="String">huge</Data></Cell></Row>` +
            `<Row><Cell ss:MergeAcross="100000000"><Data ss:Type="String">m</Data></Cell></Row>` +
            `</Table></Worksheet></Workbook>`,
    );
    const md = await parseDocumentBytesToMarkdown(adversarial, "adv.xls");
    assertStringIncludes(md, "ok");
    assertStringIncludes(md, "&lt;");

    // Nested HTML table and closing tags with trailing whitespace
    const nestedHtml = enc(
        `<html><head><style>body{color:blue}</style ><script>evil()</script\n></head>` +
            `<body><table><tr><td><table><tr><th>内层</th></tr><tr><td>值</td></tr></table></td></tr></table></body></html>`,
    );
    const nestedMd = await parseDocumentBytesToMarkdown(nestedHtml, "n.xls");
    assertStringIncludes(nestedMd, "| 内层 |");
    assertStringIncludes(nestedMd, "| 值 |");
    assertEquals(nestedMd.includes("evil"), false);
    assertEquals(nestedMd.includes("color:blue"), false);
});
