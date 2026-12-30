import type { DocumentKind } from "@shared/documents.ts";
import {
    firstCommandPreviewLine,
    normalizeCodeLang,
} from "@shared/command-preview.ts";
import type { HomeNoteItem } from "../home-layouts/home-notes.ts";
import { listTasks, type TaskToggle } from "../home-layouts/note-tasks.ts";
import { parseNoteMarkdown } from "../workspace/note-summary.ts";

interface MdastNode {
    type: string;
    value?: string;
    lang?: string | null;
    checked?: boolean | null;
    children?: MdastNode[];
}

export type MastheadEntrySummary =
    | {
        kind: "code";
        /** First non-comment executable line of the code block or inline code. */
        text: string;
        /** Full code string copied by copy action. */
        code: string;
        /** Normalized language label when available. */
        lang: string | null;
    }
    | {
        kind: "tasks-only";
        text: string;
        total: number;
        done: number;
    }
    | {
        kind: "text";
        /** Readable text; inline code stays a separate monospace span. */
        segments: readonly MastheadTextSegment[];
    };

export interface MastheadTextSegment {
    text: string;
    code: boolean;
}

export interface MastheadTaskRow {
    key: string;
    note: HomeNoteItem;
    noteId: string;
    noteTitle: string;
    index: number;
    text: string;
    checked: boolean;
}

export interface MastheadTaskGroup {
    note: HomeNoteItem;
    noteId: string;
    noteTitle: string;
    items: MastheadTaskRow[];
}

export interface MastheadTasksModel {
    done: number;
    total: number;
    open: number;
    items: MastheadTaskRow[];
}

export function groupMastheadTasks(
    items: readonly MastheadTaskRow[],
): MastheadTaskGroup[] {
    const groups: MastheadTaskGroup[] = [];
    const byNote = new Map<string, MastheadTaskGroup>();
    for (const item of items) {
        let group = byNote.get(item.noteId);
        if (!group) {
            group = {
                note: item.note,
                noteId: item.noteId,
                noteTitle: item.noteTitle,
                items: [],
            };
            byNote.set(item.noteId, group);
            groups.push(group);
        }
        group.items.push(item);
    }
    return groups;
}

export function partitionMastheadTasks(
    items: readonly MastheadTaskRow[],
    justCompletedKeys: ReadonlySet<string> = new Set(),
): {
    activeItems: MastheadTaskRow[];
    completedItems: MastheadTaskRow[];
} {
    const activeItems: MastheadTaskRow[] = [];
    const completedItems: MastheadTaskRow[] = [];
    for (const item of items) {
        if (!item.checked || justCompletedKeys.has(item.key)) {
            activeItems.push(item);
        } else {
            completedItems.push(item);
        }
    }
    return { activeItems, completedItems };
}

export function mastheadTaskKey(noteId: string, index: number): string {
    return `${noteId}:${index}`;
}

const SKIP_READABLE = new Set([
    "html",
    "definition",
    "image",
    "imageReference",
    "thematicBreak",
]);
const INLINE_TYPES = new Set([
    "paragraph",
    "heading",
    "strong",
    "emphasis",
    "delete",
    "link",
    "linkReference",
]);
const SKIP_MEANINGFUL = new Set(["html", "definition", "thematicBreak"]);

function readableSegments(node: MdastNode): MastheadTextSegment[] {
    if (SKIP_READABLE.has(node.type)) return [];
    if (node.value !== undefined) {
        return [{ text: node.value, code: node.type === "inlineCode" }];
    }
    const parts = (node.children ?? []).map(readableSegments);
    if (INLINE_TYPES.has(node.type)) return parts.flat();
    return parts.flatMap((part, index) =>
        index === 0 ? part : [{ text: " ", code: false }, ...part]
    );
}

function readableNodeText(node: MdastNode): string {
    return readableSegments(node).map((segment) => segment.text).join("");
}

function normalizeWhitespace(text: string): string {
    return text.replace(/\s+/gu, " ").trim();
}

/** Collapses whitespace across segments, trims both ends and merges neighbours of one kind. */
function normalizeSegments(
    segments: readonly MastheadTextSegment[],
): MastheadTextSegment[] {
    const result: MastheadTextSegment[] = [];
    for (const segment of segments) {
        const previous = result.at(-1);
        let text = segment.text.replace(/\s+/gu, " ");
        if (!previous || previous.text.endsWith(" ")) {
            text = text.replace(/^ /u, "");
        }
        if (!text) continue;
        if (previous?.code === segment.code) previous.text += text;
        else result.push({ text, code: segment.code });
    }
    while (result.length > 0) {
        const last = result[result.length - 1];
        last.text = last.text.replace(/ $/u, "");
        if (last.text) break;
        result.pop();
    }
    return result;
}

/** Drops the first `count` characters of already normalized segments. */
function dropLeadingText(
    segments: readonly MastheadTextSegment[],
    count: number,
): MastheadTextSegment[] {
    let remaining = count;
    const rest: MastheadTextSegment[] = [];
    for (const segment of segments) {
        if (remaining >= segment.text.length) {
            remaining -= segment.text.length;
            continue;
        }
        rest.push({ text: segment.text.slice(remaining), code: segment.code });
        remaining = 0;
    }
    return normalizeSegments(rest);
}

function isMeaningfulBlock(node: MdastNode): boolean {
    if (SKIP_MEANINGFUL.has(node.type)) return false;
    if (node.type === "code") return Boolean(node.value?.trim());
    return normalizeWhitespace(readableNodeText(node)).length > 0 ||
        containsTaskItems(node);
}

function containsTaskItems(node: MdastNode): boolean {
    if (node.type === "listItem" && typeof node.checked === "boolean") {
        return true;
    }
    return (node.children ?? []).some(containsTaskItems);
}

function isOnlyTasksBlock(node: MdastNode): boolean {
    if (node.type === "list") {
        const items = node.children ?? [];
        return items.length > 0 && items.every(isOnlyTasksBlock);
    }
    if (node.type === "listItem") {
        if (typeof node.checked !== "boolean") return false;
        for (const child of node.children ?? []) {
            if (child.type === "list" && !isOnlyTasksBlock(child)) {
                return false;
            }
        }
        return true;
    }
    if (node.type === "blockquote") {
        const children = (node.children ?? []).filter(isMeaningfulBlock);
        return children.length > 0 && children.every(isOnlyTasksBlock);
    }
    return false;
}

function countTasksInBlocks(
    blocks: readonly MdastNode[],
): { done: number; total: number } {
    const progress = { done: 0, total: 0 };
    const walk = (node: MdastNode) => {
        if (node.type === "listItem" && typeof node.checked === "boolean") {
            progress.total++;
            if (node.checked) progress.done++;
        }
        for (const child of node.children ?? []) walk(child);
    };
    for (const block of blocks) walk(block);
    return progress;
}

function extractStandaloneCode(
    block: MdastNode,
): { code: string; lang: string | null } | null {
    if (block.type === "code" && typeof block.value === "string") {
        const trimmed = block.value.replace(/\r\n/gu, "\n").trim();
        return trimmed.length > 0
            ? { code: trimmed, lang: normalizeCodeLang(block.lang) }
            : null;
    }
    if (block.type === "paragraph") {
        const meaningful = (block.children ?? []).filter((child) =>
            !(child.type === "text" && (!child.value || !child.value.trim()))
        );
        if (
            meaningful.length === 1 &&
            meaningful[0].type === "inlineCode" &&
            typeof meaningful[0].value === "string"
        ) {
            const trimmed = meaningful[0].value.trim();
            return trimmed.length > 0 ? { code: trimmed, lang: null } : null;
        }
    }
    return null;
}

interface EntrySource {
    title: string | null;
    displayTitle: string;
    body: string;
    kind?: DocumentKind;
    primaryCommand?: string | null;
    primaryCommandLang?: string | null;
}

// Home edits replace the note object, including optimistic edits at the same
// version. Cache only the projections, never the tree or a document ID.
const summaries = new WeakMap<EntrySource, MastheadEntrySummary>();
const tasks = new WeakMap<EntrySource, TaskToggle[]>();

function tasksForNote(note: EntrySource, root?: ReturnType<typeof parseNoteMarkdown>) {
    let items = tasks.get(note);
    if (!items) {
        items = listTasks(note.body, root);
        tasks.set(note, items);
    }
    return items;
}

/**
 * Derives the masthead entry summary for a pinned document:
 * - `code`: explicit `snippet` kind with primary command, OR any meaningful code block / whole-paragraph inline code
 * - `tasks-only`: content blocks consist solely of task list items
 * - `text`: readable plain text with Markdown syntax, images and HTML removed
 * Untitled notes skip their leading title block so the first line is not repeated.
 */
export function summarizeMastheadEntry(note: EntrySource): MastheadEntrySummary {
    const cached = summaries.get(note);
    if (cached) return cached;
    const summary = deriveSummary(note);
    summaries.set(note, summary);
    return summary;
}

function deriveSummary(note: EntrySource): MastheadEntrySummary {
    if (note.kind === "snippet" && note.primaryCommand?.trim()) {
        const code = note.primaryCommand.replace(/\r\n/gu, "\n").trim();
        const lang = normalizeCodeLang(note.primaryCommandLang);
        return {
            kind: "code",
            text: firstCommandPreviewLine(code, lang),
            code,
            lang,
        };
    }

    const root = parseNoteMarkdown(note.body);
    tasksForNote(note, root);
    let blocks: MdastNode[] = root.children.filter(isMeaningfulBlock);

    const isUntitled = !note.title?.trim();
    if (isUntitled && blocks.length > 0) {
        const first = blocks[0];
        if (first.type === "heading" || first.type === "paragraph") {
            if (blocks.length > 1) {
                blocks = blocks.slice(1);
            } else {
                const segments = normalizeSegments(readableSegments(first));
                const fullText = segments.map((segment) => segment.text).join(
                    "",
                );
                const titleText = normalizeWhitespace(note.displayTitle);
                if (
                    titleText &&
                    fullText.startsWith(titleText) &&
                    fullText.length > titleText.length
                ) {
                    return {
                        kind: "text",
                        segments: dropLeadingText(segments, titleText.length),
                    };
                }
                return { kind: "text", segments: [] };
            }
        }
    }

    if (blocks.length === 0) {
        return { kind: "text", segments: [] };
    }

    // Extract the first code block or standalone inline-code paragraph even when prose precedes it.
    for (const block of blocks) {
        const extracted = extractStandaloneCode(block);
        if (extracted !== null) {
            return {
                kind: "code",
                text: firstCommandPreviewLine(extracted.code, extracted.lang),
                code: extracted.code,
                lang: extracted.lang,
            };
        }
    }

    if (blocks.every(isOnlyTasksBlock)) {
        const { done, total } = countTasksInBlocks(blocks);
        if (total > 0) {
            return {
                kind: "tasks-only",
                text: `待办 ${done} / ${total}`,
                total,
                done,
            };
        }
    }

    const segments = normalizeSegments(
        blocks.flatMap((block, index) =>
            index === 0
                ? readableSegments(block)
                : [{ text: " ", code: false }, ...readableSegments(block)]
        ),
    );
    return { kind: "text", segments };
}

/**
 * Aggregates tasks across all pinned home notes in home order, then document
 * order, including both open and completed tasks.
 */
export function aggregateMastheadTasks(
    notes: readonly HomeNoteItem[],
): MastheadTasksModel {
    let done = 0;
    let total = 0;
    const items: MastheadTaskRow[] = [];

    for (const note of notes) {
        for (const task of tasksForNote(note)) {
            total++;
            if (task.checked) done++;
            items.push({
                key: mastheadTaskKey(note.id, task.index),
                note,
                noteId: note.id,
                noteTitle: note.displayTitle,
                index: task.index,
                text: task.text,
                checked: task.checked,
            });
        }
    }

    return {
        done,
        total,
        open: Math.max(0, total - done),
        items,
    };
}

export { appendTaskToMarkdown } from "./masthead-quick-todo.ts";
