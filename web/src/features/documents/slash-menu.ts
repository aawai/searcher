import type { EditorState } from "@milkdown/prose/state";
import type { MarkdownEditorCommand } from "../markdown-editor/types.ts";

export type SlashMenuAction =
    | { kind: "paragraph" }
    | { kind: "command"; command: MarkdownEditorCommand }
    | { kind: "uploadImage" }
    | { kind: "uploadAttachment" }
    | { kind: "pagebreak" };

export type SlashMenuGroup = "text" | "list" | "insert";

export const SLASH_MENU_GROUP_LABELS: Record<SlashMenuGroup, string> = {
    text: "基础文本",
    list: "列表",
    insert: "块与媒体",
};

export interface SlashMenuItem {
    id: string;
    group: SlashMenuGroup;
    label: string;
    description: string;
    shortcut?: string;
    aliases: readonly string[];
    action: SlashMenuAction;
}

export const SLASH_MENU_ITEMS: readonly SlashMenuItem[] = [
    {
        id: "paragraph",
        group: "text",
        label: "正文",
        description: "普通段落文本",
        aliases: ["text", "p", "paragraph", "zhengwen"],
        action: { kind: "paragraph" },
    },
    {
        id: "heading1",
        group: "text",
        label: "一级标题",
        description: "大号章节标题",
        shortcut: "#",
        aliases: ["h1", "heading1", "title", "biaoti1"],
        action: { kind: "command", command: "heading1" },
    },
    {
        id: "heading2",
        group: "text",
        label: "二级标题",
        description: "中号小节标题",
        shortcut: "##",
        aliases: ["h2", "heading2", "subtitle", "biaoti2"],
        action: { kind: "command", command: "heading2" },
    },
    {
        id: "heading3",
        group: "text",
        label: "三级标题",
        description: "小号分组标题",
        shortcut: "###",
        aliases: ["h3", "heading3", "biaoti3"],
        action: { kind: "command", command: "heading3" },
    },
    {
        id: "bulletList",
        group: "list",
        label: "无序列表",
        description: "项目符号列表",
        shortcut: "-",
        aliases: ["ul", "bullet", "list", "liebiao"],
        action: { kind: "command", command: "bulletList" },
    },
    {
        id: "orderedList",
        group: "list",
        label: "有序列表",
        description: "编号顺序列表",
        shortcut: "1.",
        aliases: ["ol", "ordered", "number", "bianhao"],
        action: { kind: "command", command: "orderedList" },
    },
    {
        id: "taskList",
        group: "list",
        label: "任务列表",
        description: "带复选框的待办事项",
        shortcut: "[]",
        aliases: ["todo", "task", "check", "daiban"],
        action: { kind: "command", command: "taskList" },
    },
    {
        id: "blockquote",
        group: "insert",
        label: "引用",
        description: "突出引述内容",
        shortcut: ">",
        aliases: ["quote", "blockquote", "yinyong"],
        action: { kind: "command", command: "blockquote" },
    },
    {
        id: "codeBlock",
        group: "insert",
        label: "代码块",
        description: "支持语法高亮的代码段",
        shortcut: "```",
        aliases: ["code", "pre", "fence", "daima"],
        action: { kind: "command", command: "codeBlock" },
    },
    {
        id: "table",
        group: "insert",
        label: "表格",
        description: "插入 3×3 表格",
        shortcut: "3×3",
        aliases: ["table", "grid", "biaoge"],
        action: { kind: "command", command: "table" },
    },
    {
        id: "image",
        group: "insert",
        label: "图片",
        description: "上传并插入图片",
        aliases: ["img", "image", "photo", "tupian"],
        action: { kind: "uploadImage" },
    },
    {
        id: "attachment",
        group: "insert",
        label: "附件",
        description: "上传办公文档、PDF 或压缩包",
        aliases: ["file", "attachment", "doc", "pdf", "zip", "fujian"],
        action: { kind: "uploadAttachment" },
    },
    {
        id: "horizontalRule",
        group: "insert",
        label: "分隔线",
        description: "水平分割线",
        shortcut: "---",
        aliases: ["hr", "divider", "line", "fengexian"],
        action: { kind: "command", command: "horizontalRule" },
    },
    {
        id: "pagebreak",
        group: "insert",
        label: "分页符",
        description: "强制换页（分页与打印）",
        aliases: ["page", "pagebreak", "break", "fenye"],
        action: { kind: "pagebreak" },
    },
];

export interface SlashQueryMatch {
    query: string;
    from: number;
    to: number;
}

const SLASH_TRIGGER_RE = /(?:^|\s)\/([^\s/]*)$/;

/**
 * Detects an active `/query` trigger at the collapsed caret inside a non-code paragraph.
 * Returns `null` for URLs like `https://`, non-empty selections, or inside code blocks.
 */
export function detectSlashQuery(state: EditorState): SlashQueryMatch | null {
    const { selection } = state;
    if (!selection.empty) return null;

    const { $from } = selection;
    if ($from.parent.type.name !== "paragraph") return null;

    // Never trigger inside code blocks.
    for (let d = $from.depth; d > 0; d--) {
        if ($from.node(d).type.name === "code_block") return null;
    }

    const textBefore = $from.parent.textBetween(
        0,
        $from.parentOffset,
        undefined,
        "\ufffc",
    );
    const match = textBefore.match(SLASH_TRIGGER_RE);
    if (!match) return null;

    const query = match[1] ?? "";
    const slashLength = query.length + 1; // include leading `/`
    const to = selection.from;
    const from = to - slashLength;
    if (from < $from.start()) return null;

    return { query, from, to };
}

/** Filters slash menu items by label, description, or alias. */
export function filterSlashMenuItems(query: string): SlashMenuItem[] {
    const q = query.trim().toLowerCase();
    if (!q) return [...SLASH_MENU_ITEMS];
    return SLASH_MENU_ITEMS.filter((item) =>
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.aliases.some((alias) => alias.toLowerCase().includes(q))
    );
}
