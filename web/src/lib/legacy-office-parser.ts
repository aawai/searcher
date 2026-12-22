const MAX_EXTRACTED_CHARS = 500_000;
const MAX_COLS = 512;
const MAX_ROWS = 50_000;
const MAX_CELLS = 200_000;
const TEXT_SAMPLE_BYTES = 4096;

function hasNulByte(bytes: Uint8Array): boolean {
    const sample = Math.min(bytes.byteLength, TEXT_SAMPLE_BYTES);
    for (let i = 0; i < sample; i++) {
        if (bytes[i] === 0x00) return true;
    }
    return false;
}

const NAMED_ENTITIES: Record<string, string> = {
    nbsp: " ",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    amp: "&",
};

function decodeEntities(raw: string): string {
    // Single-pass decoding prevents double-unescaping (e.g. `&#38;lt;` stays `&lt;`).
    return raw.replace(
        /&(?:#x([0-9a-fA-F]+)|#(\d+)|(nbsp|lt|gt|quot|apos|amp));/g,
        (match, hex?: string, dec?: string, named?: string) => {
            if (named) return NAMED_ENTITIES[named] ?? match;
            const code = hex ? parseInt(hex, 16) : parseInt(dec ?? "", 10);
            if (
                !Number.isFinite(code) ||
                code <= 0 ||
                code > 0x10ffff ||
                (code >= 0xd800 && code <= 0xdfff)
            ) {
                return "";
            }
            return String.fromCodePoint(code);
        },
    );
}

function cleanCellText(raw: string): string {
    return decodeEntities(
        raw
            .replace(/<br\s*\/?>/gi, " ")
            .replace(/<[^>]*>/g, ""),
    )
        .replace(/[\r\n\t]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replaceAll("|", "\\|");
}

function rowsToGfmTable(rows: string[][]): string {
    const nonEmpty = rows.filter((r) => r.some((cell) => cell.length > 0));
    if (nonEmpty.length === 0) return "";
    const colCount = Math.min(
        MAX_COLS,
        nonEmpty.reduce((max, r) => Math.max(max, r.length), 0),
    );
    if (colCount === 0) return "";

    const padRow = (r: string[]) => {
        const cells = new Array<string>(colCount);
        for (let i = 0; i < colCount; i++) {
            cells[i] = r[i] ?? "";
        }
        return `| ${cells.join(" | ")} |`;
    };

    const header = padRow(nonEmpty[0]);
    const separator = `| ${new Array(colCount).fill("---").join(" | ")} |`;
    const body = nonEmpty.slice(1).map(padRow);
    return [header, separator, ...body].join("\n");
}

function getAttr(attrs: string, name: string): string | null {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(
        `(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
        "i",
    );
    const match = re.exec(attrs);
    if (!match) return null;
    return decodeEntities(match[1] ?? match[2] ?? match[3] ?? "");
}

function detectDeclaredEncoding(head: string): string {
    const xmlEnc = /<\?xml\b[^>]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(head);
    const metaCharset =
        /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([a-zA-Z0-9_-]+)/i.exec(head);
    const declared = (xmlEnc?.[1] ?? metaCharset?.[1] ?? "")
        .trim()
        .toLowerCase();
    if (
        declared === "gbk" ||
        declared === "gb2312" ||
        declared === "gb18030" ||
        declared === "x-gbk"
    ) {
        return "gb18030";
    }
    return "utf-8";
}

function decodeOfficeTextBytes(bytes: Uint8Array, asciiHead: string): string {
    const encoding = detectDeclaredEncoding(asciiHead);
    if (encoding !== "utf-8") {
        try {
            return new TextDecoder(encoding, { fatal: false })
                .decode(bytes)
                .replace(/^\uFEFF/, "");
        } catch {
            // Fall through to UTF-8 if runtime lacks the legacy label.
        }
    }
    return new TextDecoder("utf-8", { fatal: false })
        .decode(bytes)
        .replace(/^\uFEFF/, "");
}

function parseSpreadsheetMl(xml: string): string {
    const sections: string[] = [];
    // Quote-aware attribute matcher so `>` inside attributes like `ss:Formula="=IF(A1>0,1,0)"` doesn't truncate.
    const sheetRe =
        /<(?:ss:)?Worksheet\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/(?:ss:)?Worksheet\s*>/gi;
    const rowRe =
        /<(?:ss:)?Row\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/(?:ss:)?Row\s*>/gi;
    const cellRe =
        /<(?:ss:)?Cell\b((?:[^>"']|"[^"]*"|'[^']*')*)(?:\/>|>([\s\S]*?)<\/(?:ss:)?Cell\s*>)/gi;
    const dataRe =
        /<(?:ss:)?Data\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/(?:ss:)?Data\s*>/i;

    let sheetMatch: RegExpExecArray | null;
    let totalChars = 0;
    let totalRows = 0;
    let totalCells = 0;
    while ((sheetMatch = sheetRe.exec(xml)) !== null) {
        if (totalRows >= MAX_ROWS || totalCells >= MAX_CELLS) break;
        const sheetName = (getAttr(sheetMatch[1] ?? "", "ss:Name") ??
            getAttr(sheetMatch[1] ?? "", "Name") ??
            "").trim();
        const sheetBody = sheetMatch[2] ?? "";
        const rows: string[][] = [];

        rowRe.lastIndex = 0;
        let rowMatch: RegExpExecArray | null;
        while ((rowMatch = rowRe.exec(sheetBody)) !== null) {
            if (totalRows >= MAX_ROWS || totalCells >= MAX_CELLS) break;
            const rowBody = rowMatch[1] ?? "";
            const row: string[] = [];
            let colIndex = 0;

            cellRe.lastIndex = 0;
            let cellMatch: RegExpExecArray | null;
            while ((cellMatch = cellRe.exec(rowBody)) !== null) {
                if (totalCells >= MAX_CELLS) break;
                const attrs = cellMatch[1] ?? "";
                const explicitIndex = getAttr(attrs, "ss:Index") ??
                    getAttr(attrs, "Index");
                if (explicitIndex) {
                    const parsedIdx = parseInt(explicitIndex, 10);
                    if (Number.isFinite(parsedIdx) && parsedIdx >= 1) {
                        colIndex = parsedIdx - 1;
                    }
                }
                if (colIndex >= MAX_COLS) break;
                while (row.length < colIndex && row.length < MAX_COLS) {
                    if (totalCells >= MAX_CELLS) break;
                    row.push("");
                    totalCells++;
                }
                if (row.length < colIndex || totalCells >= MAX_CELLS) break;

                const cellBody = cellMatch[2] ?? "";
                const dataMatch = dataRe.exec(cellBody);
                const text = dataMatch ? cleanCellText(dataMatch[1] ?? "") : "";
                row[colIndex] = text;
                colIndex++;
                totalCells++;

                const mergeAcrossRaw = getAttr(attrs, "ss:MergeAcross") ??
                    getAttr(attrs, "MergeAcross");
                if (mergeAcrossRaw) {
                    const mergeAcross = parseInt(mergeAcrossRaw, 10);
                    if (Number.isFinite(mergeAcross) && mergeAcross > 0) {
                        const count = Math.min(
                            mergeAcross,
                            MAX_COLS - colIndex,
                            MAX_CELLS - totalCells,
                        );
                        for (let m = 0; m < count; m++) {
                            row[colIndex] = "";
                            colIndex++;
                            totalCells++;
                        }
                    }
                }
            }
            if (row.length > 0) {
                rows.push(row);
                totalRows++;
            }
        }

        const table = rowsToGfmTable(rows);
        if (!table) continue;
        const section = sheetName ? `## ${sheetName}\n\n${table}` : table;
        sections.push(section);
        totalChars += section.length;
        if (totalChars >= MAX_EXTRACTED_CHARS) break;
    }

    const output = sections.join("\n\n").trim();
    return output.length > MAX_EXTRACTED_CHARS
        ? output.slice(0, MAX_EXTRACTED_CHARS)
        : output;
}

function extractLeafTableBodies(html: string): string[] {
    const tagRe = /<\/?table\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
    const stack: Array<{ contentStart: number; hasChildTable: boolean }> = [];
    const leafBodies: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = tagRe.exec(html)) !== null) {
        const token = match[0];
        const isClosing = token.startsWith("</");
        if (!isClosing) {
            if (stack.length > 0) {
                stack[stack.length - 1].hasChildTable = true;
            }
            stack.push({
                contentStart: match.index + token.length,
                hasChildTable: false,
            });
        } else if (stack.length > 0) {
            const top = stack.pop()!;
            if (!top.hasChildTable) {
                leafBodies.push(html.slice(top.contentStart, match.index));
            }
        }
    }
    return leafBodies;
}

function parseHtmlOfficeDocument(html: string): string {
    const cleaned = html
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "")
        .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");

    const tables: string[] = [];
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
    const cellRe = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)\s*>/gi;

    let totalRows = 0;
    let totalCells = 0;
    let totalChars = 0;
    for (const tableBody of extractLeafTableBodies(cleaned)) {
        if (
            totalRows >= MAX_ROWS ||
            totalCells >= MAX_CELLS ||
            totalChars >= MAX_EXTRACTED_CHARS
        ) {
            break;
        }
        const rows: string[][] = [];
        rowRe.lastIndex = 0;
        let rowMatch: RegExpExecArray | null;
        while ((rowMatch = rowRe.exec(tableBody)) !== null) {
            if (totalRows >= MAX_ROWS || totalCells >= MAX_CELLS) break;
            const rowBody = rowMatch[1] ?? "";
            const row: string[] = [];
            cellRe.lastIndex = 0;
            let cellMatch: RegExpExecArray | null;
            while ((cellMatch = cellRe.exec(rowBody)) !== null) {
                if (row.length >= MAX_COLS || totalCells >= MAX_CELLS) break;
                row.push(cleanCellText(cellMatch[1] ?? ""));
                totalCells++;
            }
            if (row.length > 0) {
                rows.push(row);
                totalRows++;
            }
        }
        const gfm = rowsToGfmTable(rows);
        if (gfm) {
            tables.push(gfm);
            totalChars += gfm.length;
        }
    }

    if (tables.length > 0) {
        const output = tables.join("\n\n").trim();
        return output.length > MAX_EXTRACTED_CHARS
            ? output.slice(0, MAX_EXTRACTED_CHARS)
            : output;
    }

    // Fallback: extract readable plain text lines from HTML-exported .doc/.xls.
    const plain = decodeEntities(
        cleaned
            .replace(/<(?:\/(?:p|div|li|h[1-6]|tr)|br\s*\/?)>/gi, "\n")
            .replace(/<[^>]*>/g, ""),
    )
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join("\n\n")
        .trim();
    return plain.length > MAX_EXTRACTED_CHARS
        ? plain.slice(0, MAX_EXTRACTED_CHARS)
        : plain;
}

/**
 * Parses text-based legacy Office exports (Excel 2003 XML SpreadsheetML and
 * HTML-table `.xls` / `.doc`) directly to Markdown without invoking anydoc-wasm.
 * Returns `null` for binary or unrelated files so callers can fall through.
 */
export function tryParseLegacyOfficeTextToMarkdown(
    bytes: Uint8Array,
    fileName: string,
): string | null {
    if (bytes.byteLength === 0 || hasNulByte(bytes)) return null;
    const lowerName = fileName.trim().toLowerCase();
    const isLegacyExt = lowerName.endsWith(".xls") ||
        lowerName.endsWith(".doc");

    const asciiHead = new TextDecoder("utf-8", { fatal: false })
        .decode(bytes.subarray(0, 2048))
        .replace(/^\uFEFF/, "")
        .trimStart();
    const head = asciiHead.toLowerCase();

    const isSpreadsheetMl =
        (head.startsWith("<?xml") &&
            (head.includes("schemas-microsoft-com:office:spreadsheet") ||
                head.includes("<workbook"))) ||
        head.startsWith("<workbook");

    if (isSpreadsheetMl) {
        const text = decodeOfficeTextBytes(bytes, asciiHead);
        return parseSpreadsheetMl(text);
    }

    if (
        isLegacyExt &&
        (head.startsWith("<!doctype html") ||
            head.startsWith("<html") ||
            head.startsWith("<head") ||
            head.startsWith("<meta") ||
            head.startsWith("<table"))
    ) {
        const text = decodeOfficeTextBytes(bytes, asciiHead);
        return parseHtmlOfficeDocument(text);
    }

    return null;
}
