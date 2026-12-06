import { commandsCtx, editorViewCtx, schemaCtx } from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import {
    insertHrCommand,
    toggleEmphasisCommand,
    toggleInlineCodeCommand,
    toggleLinkCommand,
    toggleStrongCommand,
} from "@milkdown/preset-commonmark";
import {
    insertTableCommand,
    toggleStrikethroughCommand,
} from "@milkdown/preset-gfm";
import { lift, setBlockType, wrapIn } from "@milkdown/prose/commands";
import { closeHistory } from "@milkdown/prose/history";
import type { Mark, Node, NodeType } from "@milkdown/prose/model";
import { liftListItem, wrapInList } from "@milkdown/prose/schema-list";
import {
    type EditorState,
    TextSelection,
    type Transaction,
} from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";

import type {
    MarkdownEditorCommand,
    MarkdownEditorCommandParams,
} from "./types.ts";

export type { MarkdownEditorCommand, MarkdownEditorCommandParams };

const dispatchClosed =
    (dispatch: EditorView["dispatch"]) => (tr: Transaction) => {
        closeHistory(tr);
        dispatch(tr);
    };

const SIMPLE_COMMANDS = {
    bold: toggleStrongCommand,
    italic: toggleEmphasisCommand,
    strike: toggleStrikethroughCommand,
    inlineCode: toggleInlineCodeCommand,
    horizontalRule: insertHrCommand,
} as const;

/** Formatting must use the visible selection, even before selectionchange delivery. */
export function syncNativeTextSelection(view: EditorView): void {
    if (
        view.composing || !view.hasFocus() ||
        !(view.state.selection instanceof TextSelection)
    ) return;
    const selection = view.dom.ownerDocument.getSelection();
    if (
        !selection?.anchorNode || !selection.focusNode ||
        !view.dom.contains(selection.anchorNode) ||
        !view.dom.contains(selection.focusNode)
    ) return;
    const anchor = view.posAtDOM(selection.anchorNode, selection.anchorOffset);
    const head = view.posAtDOM(selection.focusNode, selection.focusOffset);
    const next = TextSelection.between(
        view.state.doc.resolve(anchor),
        view.state.doc.resolve(head),
    );
    if (!next.eq(view.state.selection)) {
        view.dispatch(view.state.tr.setSelection(next));
    }
}

function toggleHeading(ctx: Ctx, level: 1 | 2 | 3): boolean {
    const view = ctx.get(editorViewCtx);
    const { heading, paragraph } = ctx.get(schemaCtx).nodes;
    if (!heading || !paragraph) return false;

    const { state, dispatch } = view;
    let allMatch = true;
    let count = 0;
    state.doc.nodesBetween(state.selection.from, state.selection.to, (node) => {
        if (!node.isTextblock) return;
        count++;
        if (node.type !== heading || node.attrs.level !== level) {
            allMatch = false;
        }
    });
    const toParagraph = count > 0 && allMatch;
    return setBlockType(
        toParagraph ? paragraph : heading,
        toParagraph ? {} : { level },
    )(state, dispatchClosed(dispatch));
}

function isInsideNodeType(state: EditorState, nodeType: NodeType): boolean {
    let allInside = true;
    let count = 0;
    state.doc.nodesBetween(
        state.selection.from,
        state.selection.to,
        (node, pos) => {
            if (!node.isTextblock) return;
            count++;
            const $pos = state.doc.resolve(pos);
            let found = false;
            for (let d = $pos.depth; d > 0; d--) {
                if ($pos.node(d).type === nodeType) {
                    found = true;
                    break;
                }
            }
            if (!found) allInside = false;
        },
    );
    return count > 0 && allInside;
}

function toggleBlockquote(ctx: Ctx): boolean {
    const view = ctx.get(editorViewCtx);
    const blockquote = ctx.get(schemaCtx).nodes.blockquote;
    if (!blockquote) return false;
    const cmd = isInsideNodeType(view.state, blockquote)
        ? lift
        : wrapIn(blockquote);
    return cmd(view.state, dispatchClosed(view.dispatch));
}

function getSelectedListItems(state: EditorState, listItemType: NodeType) {
    const items: Array<{ node: Node; pos: number }> = [];
    state.doc.nodesBetween(
        state.selection.from,
        state.selection.to,
        (node, pos) => {
            if (node.type === listItemType) items.push({ node, pos });
        },
    );
    if (items.length === 0) {
        const { $from } = state.selection;
        for (let d = $from.depth; d > 0; d--) {
            const ancestor = $from.node(d);
            if (ancestor.type === listItemType) {
                items.push({ node: ancestor, pos: $from.before(d) });
                break;
            }
        }
    }
    return items;
}

function getParentList(
    state: EditorState,
    itemPos: number,
    bulletList: NodeType,
    orderedList: NodeType,
) {
    const $pos = state.doc.resolve(itemPos);
    for (let d = $pos.depth; d > 0; d--) {
        const node = $pos.node(d);
        if (node.type === bulletList || node.type === orderedList) {
            return { node, depth: d, pos: $pos.before(d) };
        }
    }
    return null;
}

function toggleList(
    ctx: Ctx,
    targetKind: "bullet" | "ordered" | "task",
): boolean {
    const view = ctx.get(editorViewCtx);
    const {
        bullet_list: bulletList,
        ordered_list: orderedList,
        list_item: listItem,
    } = ctx.get(schemaCtx).nodes;
    if (!bulletList || !orderedList || !listItem) return false;

    const { state, dispatch } = view;
    const targetListType = targetKind === "ordered" ? orderedList : bulletList;
    const items = getSelectedListItems(state, listItem);

    if (items.length > 0) {
        const allSame = items.every(({ node, pos }) => {
            const parent = getParentList(state, pos, bulletList, orderedList);
            if (!parent || parent.node.type !== targetListType) return false;
            const isTask = node.attrs.checked != null;
            return targetKind === "ordered" ||
                (targetKind === "task" ? isTask : !isTask);
        });
        if (allSame) {
            return liftListItem(listItem)(state, dispatchClosed(dispatch));
        }

        const tr = state.tr;
        const parents = new Map<number, { node: Node; pos: number }>();
        for (const { pos } of items) {
            const p = getParentList(state, pos, bulletList, orderedList);
            if (p) parents.set(p.pos, p);
        }
        for (const [pPos, p] of parents) {
            if (p.node.type !== targetListType) {
                tr.setNodeMarkup(pPos, targetListType);
            }
        }
        for (const { node, pos } of items) {
            tr.setNodeMarkup(pos, undefined, {
                ...node.attrs,
                listType: targetKind === "ordered" ? "ordered" : "bullet",
                checked: targetKind === "task"
                    ? (node.attrs.checked ?? false)
                    : null,
            });
        }
        dispatchClosed(dispatch)(tr);
        return true;
    }

    return wrapInList(targetListType)(state, (tr) => {
        if (targetKind === "task") {
            tr.doc.descendants((node, pos) => {
                if (node.type === listItem && node.attrs.checked == null) {
                    tr.setNodeMarkup(pos, undefined, {
                        ...node.attrs,
                        checked: false,
                    });
                }
            });
        }
        dispatchClosed(dispatch)(tr);
    });
}

function linkRangeAtCursor(
    state: EditorState,
    mark: Mark,
): { from: number; to: number } | null {
    const { $from } = state.selection;
    let offset = $from.start();
    let start = -1;
    let end = offset;
    let result: { from: number; to: number } | null = null;
    const record = () => {
        if (start >= 0 && start <= $from.pos && $from.pos <= end) {
            result = { from: start, to: end };
        }
    };
    $from.parent.forEach((node) => {
        const next = offset + node.nodeSize;
        if (node.marks.some((candidate) => candidate.eq(mark))) {
            if (start < 0) start = offset;
            end = next;
        } else {
            record();
            start = -1;
        }
        offset = next;
    });
    record();
    return result;
}

function toggleLink(
    ctx: Ctx,
    params?: { href?: string; title?: string },
): boolean {
    const view = ctx.get(editorViewCtx);
    const schema = ctx.get(schemaCtx);
    const commands = ctx.get(commandsCtx);
    const linkMark = schema.marks.link;
    if (!linkMark) return false;

    const { state, dispatch } = view;
    const { from, to, empty, $from } = state.selection;
    const existingMark = $from.marks().find((m) => m.type === linkMark);

    if (
        !params && (state.doc.rangeHasMark(from, to, linkMark) || existingMark)
    ) {
        if (existingMark && empty) {
            const range = linkRangeAtCursor(state, existingMark);
            if (!range) return false;
            dispatchClosed(dispatch)(
                state.tr.removeMark(range.from, range.to, linkMark),
            );
            return true;
        }
        return commands.call(toggleLinkCommand.key);
    }

    const href = params?.href ?? "https://";
    const title = params?.title ?? "";
    if (!empty) return commands.call(toggleLinkCommand.key, { href, title });

    const mark = linkMark.create({ href, title });
    if (existingMark) {
        const range = linkRangeAtCursor(state, existingMark);
        if (!range) return false;
        dispatchClosed(dispatch)(
            state.tr.removeMark(range.from, range.to, linkMark)
                .addMark(range.from, range.to, mark),
        );
        return true;
    }
    dispatchClosed(dispatch)(
        state.tr.replaceSelectionWith(
            schema.text(title || href || "链接", [mark]),
            false,
        ),
    );
    return true;
}

function toggleCodeBlock(ctx: Ctx, params?: { language?: string }): boolean {
    const view = ctx.get(editorViewCtx);
    const { code_block: codeBlock, paragraph } = ctx.get(schemaCtx).nodes;
    if (!codeBlock || !paragraph) return false;

    const { state, dispatch } = view;
    const cmd = state.selection.$from.parent.type === codeBlock
        ? setBlockType(paragraph)
        : setBlockType(codeBlock, { language: params?.language ?? "" });
    return cmd(state, dispatchClosed(dispatch));
}

/**
 * Executes a shared markdown editor command within the Milkdown context.
 * Returns `false` during active IME composition to prevent character corruption.
 */
export function executeCommand<
    C extends MarkdownEditorCommand = MarkdownEditorCommand,
>(
    ctx: Ctx,
    command: C,
    params?: MarkdownEditorCommandParams[C],
): boolean {
    const view = ctx.get(editorViewCtx);
    if (view.composing) return false;

    syncNativeTextSelection(view);
    const commands = ctx.get(commandsCtx);

    if (command in SIMPLE_COMMANDS) {
        return commands.call(
            SIMPLE_COMMANDS[command as keyof typeof SIMPLE_COMMANDS].key,
        );
    }
    switch (command) {
        case "heading1":
            return toggleHeading(ctx, 1);
        case "heading2":
            return toggleHeading(ctx, 2);
        case "heading3":
            return toggleHeading(ctx, 3);
        case "bulletList":
            return toggleList(ctx, "bullet");
        case "orderedList":
            return toggleList(ctx, "ordered");
        case "taskList":
            return toggleList(ctx, "task");
        case "blockquote":
            return toggleBlockquote(ctx);
        case "link":
            return toggleLink(
                ctx,
                params as { href?: string; title?: string } | undefined,
            );
        case "codeBlock":
            return toggleCodeBlock(
                ctx,
                params as { language?: string } | undefined,
            );
        case "table":
            return commands.call(
                insertTableCommand.key,
                (params as { rows?: number; cols?: number }) ??
                    { rows: 3, cols: 3 },
            );
        default:
            return false;
    }
}
