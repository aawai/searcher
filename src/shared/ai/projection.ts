import { parseReferencedNotesMessage } from "./referenced-notes.ts";

const protocol = /^<referenced_notes>\r?\n\[引用笔记\s/u;
const hiddenTag =
    /<(\/?)(think|thinking|reasoning|tool_call|tool_result|function_call|tool_response)(?=[\s>]|$)/gi;
const closingEnd = /\s*>/y;

function visibleAssistantText(content: string): string {
    const stack: string[] = [];
    let start = 0;
    let visible = "";
    hiddenTag.lastIndex = 0;
    for (let tag; (tag = hiddenTag.exec(content)); ) {
        const name = tag[2].toLowerCase();
        if (!tag[1]) {
            if (!stack.length) visible += content.slice(start, tag.index);
            stack.push(name);
        } else if (stack.at(-1) === name) {
            closingEnd.lastIndex = hiddenTag.lastIndex;
            if (!closingEnd.test(content)) continue;
            stack.pop();
            if (!stack.length) start = closingEnd.lastIndex;
        }
    }
    return (stack.length ? visible : visible + content.slice(start)).trim();
}

/** Only visible message text may enter history, naming or a derived summary. */
export function projectMessage(role: string, content: string): string {
    if (role === "assistant") return visibleAssistantText(content);
    if (role !== "user") return "";
    if (!protocol.test(content)) return content;
    const parsed = parseReferencedNotesMessage(content);
    if (
        !parsed.hasReferencedNotes ||
        /<\/?referenced_notes>/.test(parsed.userText)
    )
        return "";
    return parsed.userText;
}

/** Preserve a stored redaction, including an explicitly empty one. */
export function visibleMessageText(message: {
    role: string;
    content: string;
    projection?: string | null;
}): string {
    return message.projection ?? projectMessage(message.role, message.content);
}

export function questionTitle(question: string): string {
    return question.trim().replace(/\s+/gu, " ").slice(0, 30) || "新对话";
}

export function projectTitle(
    title: string,
    manual: boolean,
    firstQuestion?: string,
): string {
    return !manual && protocol.test(title)
        ? questionTitle(firstQuestion ?? "")
        : title;
}
