import { parseNoteMarkdown } from "../workspace/note-summary.ts";

interface TaskNode {
    type: string;
    checked?: boolean | null;
    position?: {
        start: { offset?: number };
        end?: { offset?: number };
    };
    children?: TaskNode[];
}

function taskNodes(node: TaskNode, list: TaskNode[]): TaskNode[] {
    if (node.type === "listItem" && typeof node.checked === "boolean") {
        list.push(node);
    }
    for (const child of node.children ?? []) taskNodes(child, list);
    return list;
}

function taskOffsets(node: TaskNode, offsets: number[]): number[] {
    if (node.type === "listItem" && typeof node.checked === "boolean") {
        const offset = node.position?.start.offset;
        if (offset !== undefined) offsets.push(offset);
    }
    for (const child of node.children ?? []) taskOffsets(child, offsets);
    return offsets;
}

const TASK_MARKER = /^(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\]/u;

/**
 * Sets the `index`-th task list item (document order, code blocks excluded) to
 * `checked` in the Markdown source. Returns null when the source has no such task.
 */
export function setTaskChecked(
    body: string,
    index: number,
    checked: boolean,
): string | null {
    const task = taskAt(body, index);
    if (!task) return null;
    const mark = task.offset + task.marker[0].length - 2;
    return body.slice(0, mark) + (checked ? "x" : " ") + body.slice(mark + 1);
}

/** Returns the marker match and source offset of the `index`-th task, or null. */
function taskAt(
    body: string,
    index: number,
): { offset: number; marker: RegExpExecArray } | null {
    const offset = taskOffsets(parseNoteMarkdown(body), [])[index];
    if (offset === undefined) return null;
    const marker = TASK_MARKER.exec(body.slice(offset));
    if (!marker) return null;
    return { offset, marker };
}

function countTasks(
    node: TaskNode,
    progress: { done: number; total: number },
): { done: number; total: number } {
    if (node.type === "listItem" && typeof node.checked === "boolean") {
        progress.total++;
        if (node.checked) progress.done++;
    }
    for (const child of node.children ?? []) countTasks(child, progress);
    return progress;
}

/** Checked and total task list items (code blocks excluded); null without tasks. */
export function taskProgress(
    body: string,
): { done: number; total: number } | null {
    const progress = countTasks(parseNoteMarkdown(body), {
        done: 0,
        total: 0,
    });
    return progress.total > 0 ? progress : null;
}

function taskLine(body: string, start: number): string {
    const end = body.indexOf("\n", start);
    return body.slice(start, end === -1 ? undefined : end).replace(/\r$/u, "")
        .trim();
}

/**
 * Returns the text of the `index`-th task row, without the list marker and
 * checkbox, so that a toggle can be matched against a newer body. Null when the
 * source has no such task.
 */
export function taskRowText(body: string, index: number): string | null {
    const task = taskAt(body, index);
    return task ? taskLine(body, task.offset + task.marker[0].length) : null;
}

/** A checkbox change, identified by ordinal plus the row text it was made on. */
export interface TaskToggle {
    index: number;
    text: string;
    checked: boolean;
}

/**
 * Lists every task list item in document order (code blocks excluded) in the
 * same ordinal space as `setTaskChecked`.
 */
export function listTasks(body: string): TaskToggle[] {
    const offsets = taskOffsets(parseNoteMarkdown(body), []);
    const items: TaskToggle[] = [];
    for (let index = 0; index < offsets.length; index++) {
        const offset = offsets[index];
        const marker = TASK_MARKER.exec(body.slice(offset));
        if (!marker) continue;
        items.push({
            index,
            text: taskLine(body, offset + marker[0].length),
            checked: marker[1] !== " ",
        });
    }
    return items;
}

/**
 * Applies `toggles` in order to `body`. Returns null when any target task is
 * missing or its row text differs, so a stale toggle never lands on another row.
 */
export function replayTaskToggles(
    body: string,
    toggles: readonly TaskToggle[],
): string | null {
    let next: string | null = body;
    for (const toggle of toggles) {
        if (next === null) return null;
        if (taskRowText(next, toggle.index) !== toggle.text) return null;
        next = setTaskChecked(next, toggle.index, toggle.checked);
    }
    return next;
}

function outdentLine(
    line: string,
    parentPrefix: string,
    extraIndent: string,
): string {
    if (!extraIndent) return line;
    if (!parentPrefix) {
        return line.startsWith(extraIndent)
            ? line.slice(extraIndent.length)
            : line.replace(
                new RegExp(`^[ \\t]{1,${extraIndent.length}}`, "u"),
                "",
            );
    }
    if (line.startsWith(parentPrefix + extraIndent)) {
        return parentPrefix + line.slice(parentPrefix.length + extraIndent.length);
    }
    return line;
}

/**
 * Removes the `index`-th task list item (document order, code blocks excluded)
 * from the Markdown source. When the task has nested subtasks, only the parent
 * task's own lines are removed and its subtasks are outdented and preserved.
 * Returns null when the source has no such task.
 */
export function removeTaskAt(body: string, index: number): string | null {
    if (index < 0) return null;
    const node = taskNodes(parseNoteMarkdown(body), [])[index];
    const startOffset = node?.position?.start.offset;
    if (!node || startOffset === undefined) return null;

    const lineStart = body.lastIndexOf("\n", startOffset - 1) + 1;
    const childList = (node.children ?? []).find((child) =>
        child.type === "list"
    );
    const childStartOffset = childList?.position?.start.offset;

    if (childList && childStartOffset !== undefined) {
        const childLineStart = body.lastIndexOf("\n", childStartOffset - 1) + 1;
        const endOffset = node.position?.end?.offset ?? childStartOffset;
        let childBlockEnd = endOffset;
        if (!(endOffset > childLineStart && body[endOffset - 1] === "\n")) {
            const nl = body.indexOf("\n", endOffset);
            childBlockEnd = nl === -1 ? body.length : nl + 1;
        }
        const parentPrefix = body.slice(lineStart, startOffset);
        const childPrefix = body.slice(childLineStart, childStartOffset);
        const isPlainIndent = /^[ \t]*$/u.test(parentPrefix) &&
            /^[ \t]*$/u.test(childPrefix);
        const extraIndent = isPlainIndent
            ? childPrefix.slice(
                0,
                Math.max(0, childPrefix.length - parentPrefix.length),
            )
            : childPrefix.startsWith(parentPrefix)
            ? childPrefix.slice(parentPrefix.length)
            : "";
        const prefixForOutdent = isPlainIndent ? "" : parentPrefix;
        const childBlock = body.slice(childLineStart, childBlockEnd);
        const promoted = childBlock
            .split(/(?<=\n)/u)
            .map((line) => outdentLine(line, prefixForOutdent, extraIndent))
            .join("");
        return body.slice(0, lineStart) + promoted + body.slice(childBlockEnd);
    }

    const endOffset = node.position?.end?.offset ?? startOffset;
    if (endOffset > startOffset && body[endOffset - 1] === "\n") {
        return body.slice(0, lineStart) + body.slice(endOffset);
    }
    const nl = body.indexOf("\n", endOffset);
    if (nl !== -1) {
        return body.slice(0, lineStart) + body.slice(nl + 1);
    }
    if (lineStart > 0) {
        const removeStart = lineStart >= 2 &&
                body[lineStart - 2] === "\r" &&
                body[lineStart - 1] === "\n"
            ? lineStart - 2
            : lineStart - 1;
        return body.slice(0, removeStart);
    }
    return "";
}
