import {
    parseSafeRichTableHtml,
    type RichTableCell,
    richTableHasSpans,
    type RichTableInlineNode,
} from "@shared/rich-table.ts";

interface MdastNode {
    type: string;
    value?: string;
    url?: string;
    alt?: string;
    title?: string;
    color?: string;
    backgroundColor?: string;
    data?: Record<string, unknown>;
    children?: MdastNode[];
}

function inlineToMdast(node: RichTableInlineNode): MdastNode {
    switch (node.type) {
        case "text":
            return { type: "text", value: node.value };
        case "hardBreak":
            return { type: "break" };
        case "inlineCode":
            return { type: "inlineCode", value: node.value };
        case "strong":
            return {
                type: "strong",
                children: node.children.map(inlineToMdast),
            };
        case "emphasis":
            return {
                type: "emphasis",
                children: node.children.map(inlineToMdast),
            };
        case "delete":
            return {
                type: "delete",
                children: node.children.map(inlineToMdast),
            };
        case "link":
            return {
                type: "link",
                url: node.href,
                ...(node.title ? { title: node.title } : {}),
                children: node.children.map(inlineToMdast),
            };
        case "textStyle": {
            const hProperties: Record<string, string> = {};
            if (node.color) hProperties.dataTextColor = node.color;
            if (node.backgroundColor) {
                hProperties.dataBgColor = node.backgroundColor;
            }
            return {
                type: "textStyle",
                color: node.color,
                backgroundColor: node.backgroundColor,
                data: {
                    color: node.color,
                    backgroundColor: node.backgroundColor,
                    hName: "span",
                    hProperties,
                },
                children: node.children.map(inlineToMdast),
            };
        }
        case "image":
            return {
                type: "image",
                url: node.src,
                alt: node.alt,
                ...(node.title ? { title: node.title } : {}),
                ...(node.width
                    ? { data: { hProperties: { width: node.width } } }
                    : {}),
            };
    }
}

function cellToMdast(cell: RichTableCell): MdastNode {
    const hProperties: Record<string, string | number> = {};
    if (cell.colspan > 1) hProperties.colSpan = cell.colspan;
    if (cell.rowspan > 1) hProperties.rowSpan = cell.rowspan;
    if (cell.isHeader && cell.scope) hProperties.scope = cell.scope;
    if (cell.align) hProperties.dataAlign = cell.align;
    return {
        type: "richTableCell",
        data: {
            hName: cell.isHeader ? "th" : "td",
            hProperties,
        },
        children: cell.inline.map(inlineToMdast),
    };
}

function transformRichTables(node: unknown): void {
    if (typeof node !== "object" || node === null) return;
    const container = node as MdastNode;
    if (!Array.isArray(container.children)) return;

    container.children = container.children.map((child) => {
        const htmlRaw = child.type === "html" && typeof child.value === "string"
            ? child.value
            : child.type === "paragraph" &&
                    Array.isArray(child.children) &&
                    child.children.length === 1 &&
                    child.children[0].type === "html" &&
                    typeof child.children[0].value === "string"
            ? child.children[0].value
            : null;
        if (htmlRaw !== null) {
            const parsed = parseSafeRichTableHtml(htmlRaw);
            if (parsed) {
                const tableChildren: MdastNode[] = [];
                if (parsed.colWidths.some((w) => w !== null)) {
                    tableChildren.push({
                        type: "richTableColGroup",
                        data: { hName: "colgroup" },
                        children: parsed.colWidths.map((w) => ({
                            type: "richTableCol",
                            data: {
                                hName: "col",
                                hProperties: w !== null
                                    ? { dataColWidth: String(w) }
                                    : {},
                            },
                        })),
                    });
                }
                tableChildren.push({
                    type: "richTableBody",
                    data: { hName: "tbody" },
                    children: parsed.rows.map((row) => ({
                        type: "richTableRow",
                        data: { hName: "tr" },
                        children: row.cells.map(cellToMdast),
                    })),
                });
                const hProperties: Record<string, string> = {};
                if (richTableHasSpans(parsed)) {
                    hProperties.dataHasSpans = "true";
                }
                if (parsed.colWidths.some((w) => w !== null)) {
                    hProperties.dataHasColwidth = "true";
                }
                return {
                    type: "richTable",
                    data: {
                        hName: "table",
                        hProperties,
                    },
                    children: tableChildren,
                };
            }
        }
        transformRichTables(child);
        return child;
    });
}

/** Standard remark plugin converting whitelisted HTML `<table>` blocks into safe mdast/hast trees. */
export function remarkSafeRichTable() {
    return (tree: unknown) => {
        transformRichTables(tree);
    };
}
