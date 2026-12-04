import { exitCode } from "@milkdown/prose/commands";
import { Plugin, PluginKey, TextSelection } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import { $prose } from "@milkdown/utils";
import { syncNativeTextSelection } from "../commands.ts";

const codeBlockExitKey = new PluginKey("codeBlockExit");

function insertParagraphAt(
    view: EditorView,
    pos: number,
    deleteRange?: { from: number; to: number },
): boolean {
    const paragraphType = view.state.schema.nodes.paragraph;
    if (!paragraphType) return false;

    let tr = view.state.tr;
    if (deleteRange) {
        tr = tr.delete(deleteRange.from, deleteRange.to);
    }
    const insertPos = deleteRange ? tr.mapping.map(pos) : pos;
    const $insert = tr.doc.resolve(insertPos);
    if (
        !$insert.parent.canReplaceWith(
            $insert.index(),
            $insert.index(),
            paragraphType,
        )
    ) {
        return false;
    }

    tr = tr.insert(insertPos, paragraphType.create());
    tr = tr.setSelection(TextSelection.near(tr.doc.resolve(insertPos + 1)));
    tr = tr.scrollIntoView();
    view.dispatch(tr);
    return true;
}

function handleCodeBlockKeyDown(
    view: EditorView,
    event: KeyboardEvent,
): boolean {
    if (view.composing || event.isComposing || event.keyCode === 229) {
        return false;
    }
    if (
        event.key === "Enter" ||
        event.key === "ArrowDown" ||
        event.key === "ArrowUp"
    ) {
        syncNativeTextSelection(view);
    }
    const { state } = view;
    const { selection } = state;
    if (!(selection instanceof TextSelection)) return false;

    const { $from } = selection;
    if ($from.parent.type.name !== "code_block") return false;

    const mod = event.ctrlKey || event.metaKey;

    // Mod+Enter exits a code block from anywhere inside it.
    if (event.key === "Enter" && mod && !event.altKey) {
        return exitCode(state, view.dispatch);
    }

    // Shift+Enter always inserts a literal newline inside a code block so
    // authors can still leave blank lines at the end without exiting.
    if (event.key === "Enter" && event.shiftKey && !mod && !event.altKey) {
        view.dispatch(state.tr.insertText("\n").scrollIntoView());
        return true;
    }

    // Plain Enter on a trailing empty line at the end of a code block removes
    // that stray empty line and exits into a new paragraph below.
    if (
        event.key === "Enter" &&
        !event.shiftKey &&
        !mod &&
        !event.altKey &&
        selection.empty &&
        $from.parentOffset === $from.parent.content.size &&
        $from.parent.textContent.endsWith("\n")
    ) {
        return insertParagraphAt(view, $from.after(), {
            from: $from.pos - 1,
            to: $from.pos,
        });
    }

    // ArrowDown on the last line of a trailing code block creates and enters a
    // paragraph below it when no following block exists.
    if (
        event.key === "ArrowDown" &&
        !event.shiftKey &&
        !mod &&
        !event.altKey &&
        selection.empty &&
        $from.depth === 1 &&
        $from.index(0) === state.doc.childCount - 1 &&
        !$from.parent.textContent.slice($from.parentOffset).includes("\n")
    ) {
        return insertParagraphAt(view, state.doc.content.size);
    }

    // ArrowUp on the first line of a leading code block creates and enters a
    // paragraph above it when no preceding block exists.
    if (
        event.key === "ArrowUp" &&
        !event.shiftKey &&
        !mod &&
        !event.altKey &&
        selection.empty &&
        $from.depth === 1 &&
        $from.index(0) === 0 &&
        !$from.parent.textContent.slice(0, $from.parentOffset).includes("\n")
    ) {
        return insertParagraphAt(view, 0);
    }

    return false;
}

/**
 * Lets authors reliably leave fenced code blocks in rich/continuous mode via
 * double Enter at the end, ArrowDown/ArrowUp at document edges, Mod+Enter, or
 * clicking the empty canvas below a trailing code block.
 */
export const codeBlockExitPlugin = $prose(() =>
    new Plugin({
        key: codeBlockExitKey,
        props: {
            handleKeyDown: handleCodeBlockKeyDown,
            handleDOMEvents: {
                mousedown(view, event) {
                    const mouseEvent = event as MouseEvent;
                    if (
                        mouseEvent.button !== 0 ||
                        mouseEvent.target !== view.dom
                    ) {
                        return false;
                    }
                    const { doc } = view.state;
                    if (doc.lastChild?.type.name !== "code_block") {
                        return false;
                    }
                    const lastDom = view.dom.lastElementChild;
                    if (!lastDom) return false;
                    if (
                        mouseEvent.clientY <=
                            lastDom.getBoundingClientRect().bottom
                    ) {
                        return false;
                    }
                    mouseEvent.preventDefault();
                    const inserted = insertParagraphAt(view, doc.content.size);
                    if (inserted) view.focus();
                    return inserted;
                },
            },
        },
    })
);
