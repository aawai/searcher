import { createContext } from "react";
import type { MentionedNoteItem } from "../ask/NoteMentionPicker.tsx";

export interface WorkbenchDraft {
    draft: string;
    notes: MentionedNoteItem[];
    spaceId?: string;
    image?: boolean;
    tool?: "apps" | "webSearch";
}
export const OpenWorkbench = createContext<((draft: string) => void) | null>(
    null,
);

// Only the editor identity is shared across sibling windows, never a draft or selection.
let currentDocument: string | undefined;
export function exposeWorkbenchDocument(id: string) {
    currentDocument = id;
    return () => {
        if (currentDocument === id) currentDocument = undefined;
    };
}
export function workbenchDocument() {
    return currentDocument;
}

export const templates = [
    { name: "总结", body: "请总结以下内容，列出关键结论和依据：\n{{内容}}" },
    {
        name: "翻译",
        body: "请将以下内容翻译为{{目标语言}}，保留原有格式：\n{{内容}}",
    },
    {
        name: "对比资料",
        body: "请按{{对比维度}}对比所选资料，注明各自的依据、差异与信息缺口。\n{{内容}}",
    },
    {
        name: "提取待办",
        body: "请从以下内容提取待办，按每行一项的 Markdown 任务列表输出。只保留明确的负责人和期限。\n{{内容}}",
    },
    { name: "生图", body: "{{画面描述}}", image: true },
];
const field = /\{\{([\p{L}\p{N}_ -]{1,48})\}\}/gu;
export function variables(body: string) {
    return [
        ...new Set(
            Array.from(body.matchAll(field), (match) => match[1].trim()).filter(
                Boolean,
            ),
        ),
    ];
}
export function fillTemplate(
    body: string,
    values: ReadonlyMap<string, string>,
) {
    // One substitution pass: never interpret fields introduced by a value as actions or variables.
    return body.replace(
        field,
        (literal, key: string) => values.get(key.trim()) ?? literal,
    );
}
export function parseSnippet(body: string) {
    const binding = /^@空间\(([A-Za-z0-9_-]+)\)\r?\n/u.exec(body);
    return {
        spaceId: binding?.[1],
        body: binding ? body.slice(binding[0].length) : body,
    };
}
export function todoLines(text: string) {
    let fence = "";
    const tasks: string[] = [];
    for (const line of text.split(/\r?\n/u)) {
        const value = line.trim();
        if (fence) {
            if (value.startsWith(fence)) fence = "";
            continue;
        }
        const marker = /^(`{3,}|~{3,})/u.exec(value);
        if (marker) {
            fence = marker[1];
            continue;
        }
        if (
            !value ||
            /^#{1,6}\s/u.test(value) ||
            /^([-*+]\s+|\d+[.)、]\s*)?\[[xX]\]/u.test(value)
        )
            continue;
        const task = value
            .replace(/^(?:[-*+]\s+|\d+[.)、]\s*)?(?:\[ \]\s*)?/u, "")
            .trim();
        if (task) tasks.push(task);
    }
    return tasks;
}
