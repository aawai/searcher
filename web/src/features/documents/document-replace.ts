import { closeHistory } from "@milkdown/prose/history";
import { TextSelection } from "@milkdown/prose/state";
import type { Node as ProseNode } from "@milkdown/prose/model";
import type { MarkdownEditorHandle } from "../markdown-editor/types.ts";
import type {
    DocumentSession,
    DocumentSessionSnapshot,
} from "./document-session-types.ts";
import { captureDocumentWrite } from "./document-readonly.ts";
import { readingFingerprint } from "./document-section.ts";
import {
    type DocumentHit,
    type FindRange,
    type ReplaceScope,
    replacementHits,
    replaceDocumentText,
    replaceSourceRanges,
} from "./document-find.ts";
import { documentBodyIssue } from "@shared/document-size.ts";

export type FindTarget = MarkdownEditorHandle | HTMLTextAreaElement;

function ranges(target: FindTarget): FindRange[] {
    if ("view" in target) {
        return target.view.state.selection.ranges.map(({ $from, $to }) => ({
            from: $from.pos,
            to: $to.pos,
        }));
    }
    return [{ from: target.selectionStart, to: target.selectionEnd }];
}

// A textarea normalizes newlines. Mirror the browser's edit boundaries with
// compact fingerprints, never a second plaintext history. For mixed endings,
// even text-only edits can delimit a later rewrite. A new input resets both stacks.
const inserting = new WeakMap<HTMLTextAreaElement, string>();
interface LineChange {
    at: number;
    before: string;
    after: string;
}
interface SourceStep {
    original: string;
    replacement: string;
    lines?: LineChange;
    typingEnd?: number;
    backward: boolean;
    from?: number;
    to?: number;
    joined: boolean;
}
interface EndingHistory {
    undo: SourceStep[];
    redo: SourceStep[];
}
const endingHistory = new WeakMap<HTMLTextAreaElement, EndingHistory>();

function observeEndings(input: HTMLTextAreaElement) {
    const history: EndingHistory = { undo: [], redo: [] };
    endingHistory.set(input, history);
    const finish = () => {
        const last = history.undo.at(-1);
        if (last) last.typingEnd = undefined;
    };
    input.addEventListener("blur", finish);
    input.addEventListener("pointerdown", finish);
    input.addEventListener("keydown", ({ key }) => {
        if (/^(?:Arrow|Home|End|Page)/.test(key)) finish();
    });
    input.addEventListener("selectionchange", () => {
        if (input.selectionStart !== input.selectionEnd ||
            input.selectionEnd !== history.undo.at(-1)?.typingEnd) finish();
    });
    return history;
}

function endingLayout(text: string) {
    return text.replace(/[^\r\n]+|\r\n?|\n/g, (part) =>
        part === "\r\n" ? "b" : part === "\r" ? "r" : part === "\n" ? "n" : "",
    );
}

function applyEndings(value: string, layout: string) {
    let i = 0;
    return value.replace(/\n/g, () => {
        const kind = layout[i++];
        return kind === "b" ? "\r\n" : kind === "r" ? "\r" : "\n";
    });
}

// Pasting or replacing starts an independent unit. Contiguous typing can pass
// through the same visible text as the start of its native undo unit. Prefer
// the complete unit there, but keep each step for browsers that split it.
function replayEndings(
    history: EndingHistory,
    undo: boolean,
    value: string,
    layout: string,
    selection?: HTMLTextAreaElement,
) {
    const from = undo ? history.undo : history.redo;
    const to = undo ? history.redo : history.undo;
    const target = readingFingerprint(value);
    let end = from.findLastIndex((step) => (undo ? step.original : step.replacement) === target);
    if (end < 0) return;
    // Undo restores the original selection. It can distinguish a separate
    // keystroke from a rewrite with an identical visible endpoint.
    const matchesSelection = (step: SourceStep) => !undo || !selection ||
        (step.from === selection.selectionStart && step.to === selection.selectionEnd);
    for (let i = end; i > 0 && (undo ? from[i].joined : from[i - 1].joined); i--) {
        const earlier = from[i - 1];
        if ((undo ? earlier.original : earlier.replacement) !== target) continue;
        if (matchesSelection(from[end])) {
            if (!matchesSelection(earlier)) continue;
            // After Backspace → Enter → typing, both the caret and the text
            // can recur. Don't consume a separate, still-undoable native edit.
            if (undo && selection?.ownerDocument.queryCommandEnabled?.("undo")) break;
        }
        end = i - 1;
    }
    while (from.length > end) {
        const step = from.pop()!;
        // Redo must follow the grouping actually observed on undo.
        if (undo) step.joined = from.length > end;
        to.push(step);
        if (!step.lines) continue;
        const { at, before, after } = step.lines;
        const remove = undo ? after : before;
        layout = layout.slice(0, at) + (undo ? before : after) + layout.slice(at + remove.length);
    }
    return applyEndings(value, layout);
}

export function sourceInputBody(
    input: HTMLTextAreaElement,
    previous: string,
    inputType: string,
    before?: FindRange,
) {
    const value = input.value;
    const proposed = inserting.get(input);
    const history = endingHistory.get(input);
    if (!previous.includes("\r") && !history && !proposed?.includes("\r")) return value;
    const replay = inputType === "historyUndo" || inputType === "historyRedo";
    if (replay) {
        const current = endingLayout(previous);
        if (history) {
            const result = replayEndings(history, inputType === "historyUndo", value, current,
                before ? input : undefined);
            if (result !== undefined) return result;
        }
        // Native history may predate the first line-ending change.
        if (current.length === endingLayout(value).length) return applyEndings(value, current);
    }
    const visible = previous.replace(/\r\n?/g, "\n");
    const planned = proposed !== undefined && proposed.replace(/\r\n?/g, "\n") === value;
    let start = 0;
    let end = visible.length;
    let tail = value.length;
    if (!planned) {
        // Repeated lines have several equally valid string diffs. Prefer the
        // browser's original range; a collapsed delete ends at the new caret.
        const delta = value.length - visible.length;
        const deletion = before && before.from === before.to && inputType?.startsWith("delete");
        const from = deletion ? input.selectionStart : before?.from;
        const to = deletion ? input.selectionStart - delta : before?.to;
        if (
            !replay && from !== undefined && to !== undefined && from >= 0 &&
            to >= from && to <= end && to + delta >= from &&
            value.startsWith(visible.slice(0, from)) && value.endsWith(visible.slice(to))
        ) {
            start = from;
            end = to;
            tail = to + delta;
        } else {
            while (end > 0 && tail > 0 && value[tail - 1] === visible[end - 1]) {
                end--;
                tail--;
            }
            while (start < tail && start < end && value[start] === visible[start]) start++;
        }
    }
    const next = planned ? proposed : spliceSourceBody(previous, start, end, value.slice(start, tail));
    if (!replay) {
        let lines: LineChange | undefined;
        // A rewrite may also change endings in a visibly unchanged prefix or suffix.
        if (planned || visible.slice(start, end).includes("\n") || value.slice(start, tail).includes("\n") ||
            (visible[start - 1] === "\n" && value[tail] === "\n")) {
            const prior = endingLayout(previous);
            const after = endingLayout(next);
            if (prior !== after) {
                let at = 0;
                let suffix = 0;
                const limit = Math.min(prior.length, after.length);
                while (at < limit && prior[at] === after[at]) at++;
                while (suffix < limit - at && prior.at(-suffix - 1) === after.at(-suffix - 1)) suffix++;
                lines = {
                    at,
                    before: prior.slice(at, prior.length - suffix),
                    after: after.slice(at, after.length - suffix),
                };
            }
        }
        const state = history ?? observeEndings(input);
        const last = state.undo.at(-1);
        const typing = !planned && before &&
            (inputType === "insertText" || inputType === "insertLineBreak" || inputType === "insertParagraph" ||
                /^delete(?:Content|Word|SoftLine|HardLine)(?:Backward|Forward)$/.test(inputType));
        // The first backward delete after insertion starts its own unit;
        // consecutive Backspaces continue it. Forward delete can join typing.
        const backward = inputType?.endsWith("Backward");
        const joined = Boolean(typing && !state.redo.length && before.from === before.to &&
            last?.typingEnd === before.from && (!backward || last.backward));
        state.redo.length = 0;
        state.undo.push({
            original: last?.replacement ?? readingFingerprint(visible),
            replacement: readingFingerprint(value),
            lines,
            joined,
            backward,
            typingEnd: typing ? tail : undefined,
            from: before?.from,
            to: before?.to,
        });
    }
    return next;
}

// Map monotonically increasing textarea offsets without indexing the entire body.
function rawRanges(body: string, hits: FindRange[]) {
    if (!body.includes("\r\n")) return hits;
    let extra = 0;
    let next = body.indexOf("\r\n");
    function raw(offset: number) {
        while (next >= 0 && next < offset + extra) {
            extra++;
            next = body.indexOf("\r\n", next + 2);
        }
        return offset + extra;
    }
    return hits.map(({ from, to }) => ({ from: raw(from), to: raw(to) }));
}

// Textarea offsets count a CRLF pair as one character. Only replace the
// corresponding raw interval; bytes on either side are not an edit.
export function spliceSourceBody(body: string, from: number, to: number, text: string) {
    return replaceSourceRanges(body, rawRanges(body, [{ from, to }]), text);
}

export function publishSourceEdit(input: HTMLTextAreaElement, body: string, text: string) {
    const visible = body.replace(/\r\n?/g, "\n");
    inserting.set(input, body);
    try {
        return Boolean(input.ownerDocument.execCommand?.(text ? "insertText" : "delete", false, text)) &&
            input.value === visible;
    } finally {
        inserting.delete(input);
    }
}

interface PreviewInput {
    session: DocumentSession;
    userId: string;
    documentId: string;
    snapshot: DocumentSessionSnapshot;
    target: FindTarget;
    scope: ReplaceScope;
    hits: DocumentHit[];
    index: number;
    replacement: string;
}

export interface ReplacePreview {
    body: string;
    count: number;
    scope: ReplaceScope;
    valid(target: FindTarget | null): boolean;
    apply(): boolean;
}

export function previewReplacement(
    input: PreviewInput,
): ReplacePreview | string {
    const { target, snapshot, session, scope, replacement, hits, index } =
        input;
    if (snapshot.draft || session.getSnapshot().draft)
        return "请先恢复或放弃本机草稿";
    const selection = ranges(target);
    const selected = replacementHits(hits, index, scope, selection);
    if (!selected.length)
        return scope === "selection"
            ? "请在正文选中要替换的文字"
            : "没有可替换的匹配";
    const writable = captureDocumentWrite(input.userId, input.documentId);
    const original = "view" in target ? target.view.state.doc : target.value;
    if (
        typeof original === "string" &&
        original !== snapshot.body.replace(/\r\n?/g, "\n")
    )
        return "正文已变化，请重新预览";
    const next =
        typeof original === "string"
            ? replaceDocumentText(
                  snapshot.body,
                  rawRanges(snapshot.body, selected),
                  replacement,
              )
            : replaceDocumentText(original, selected, replacement);
    if (next === null) return "替换后正文过长，请缩小范围或精简替换内容";
    const body =
        typeof next === "string"
            ? next
            : (target as MarkdownEditorHandle).serializeMarkdown(next);
    const issue = documentBodyIssue(body);
    if (issue) return issue;
    if (
        body === snapshot.body ||
        (typeof next !== "string" && next.eq(original as ProseNode))
    )
        return "替换前后内容相同";
    function valid(current: FindTarget | null) {
        const now = session.getSnapshot();
        if (
            current !== target ||
            !writable() ||
            now.loading ||
            now.draft ||
            now.conflict ||
            now.document?.locked ||
            snapshot.document?.id !== now.document?.id ||
            snapshot.document?.version !== now.document?.version ||
            snapshot.revision !== now.revision ||
            snapshot.editorEpoch !== now.editorEpoch ||
            snapshot.body !== now.body
        )
            return false;
        if (
            "view" in target
                ? target.view.isDestroyed ||
                  target.view.composing ||
                  target.view.state.doc !== original
                : target.readOnly ||
                  target.value !== original ||
                  target.value !== now.body.replace(/\r\n?/g, "\n")
        )
            return false;
        if (scope !== "selection") return true;
        const currentRanges = ranges(target);
        return (
            selection.length === currentRanges.length &&
            selection.every(
                ({ from, to }, i) =>
                    from === currentRanges[i].from &&
                    to === currentRanges[i].to,
            )
        );
    }
    return {
        body,
        scope,
        count: selected.length,
        valid,
        apply() {
            if (!valid(target) || !session.beforeEdit({ body })) return false;
            const caret = selected[0].from + replacement.length;
            if ("view" in target && typeof next !== "string") {
                const { view } = target;
                const tr = closeHistory(view.state.tr);
                // Keep upload bookmarks and selections outside the changed ranges intact.
                for (let i = selected.length - 1; i >= 0; i--) {
                    const { from, to } = selected[i];
                    if (!replacement) tr.delete(from, to);
                    else
                        tr.replaceWith(
                            from,
                            to,
                            tr.doc.type.schema.text(
                                replacement,
                                tr.doc.nodeAt(from)!.marks,
                            ),
                        );
                }
                if (!tr.doc.eq(next)) return false;
                tr.setSelection(TextSelection.near(tr.doc.resolve(caret)));
                view.dispatch(tr);
                if (view.state.doc === original) return false;
                view.dispatch(closeHistory(view.state.tr));
                view.focus();
                return true;
            }
            if ("view" in target) return false;
            // A value assignment bypasses native history. One input command
            // runs the normal source onChange and creates a single undo unit.
            target.focus({ preventScroll: true });
            target.select();
            const visible = body.replace(/\r\n?/g, "\n");
            if (!publishSourceEdit(target, body, visible)) {
                target.setSelectionRange(selection[0].from, selection[0].to);
                return false;
            }
            target.setSelectionRange(caret, caret);
            return true;
        },
    };
}
