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
    if (deleteRange) tr = tr.delete(deleteRange.from, deleteRange.to);
    const insertPos = deleteRange ? tr.mapping.map(pos) : pos;
    const $insert = tr.doc.resolve(insertPos);
    if (
        !$insert.parent.canReplaceWith(
            $insert.index(),
            $insert.index(),
            paragraphType,
        )
    ) return false;

    tr = tr.insert(insertPos, paragraphType.create());
    view.dispatch(
        tr.setSelection(TextSelection.near(tr.doc.resolve(insertPos + 1)))
            .scrollIntoView(),
    );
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
    ) syncNativeTextSelection(view);

    const { state } = view;
    const { selection } = state;
    if (!(selection instanceof TextSelection)) return false;

    const { $from } = selection;
    if ($from.parent.type.name !== "code_block") return false;

    const mod = event.ctrlKey || event.metaKey;
    const plain = !event.shiftKey && !mod && !event.altKey;

    if (event.key === "Enter") {
        if (mod && !event.altKey) return exitCode(state, view.dispatch);
        if (event.shiftKey && !mod && !event.altKey) {
            view.dispatch(state.tr.insertText("\n").scrollIntoView());
            return true;
        }
        if (
            plain && selection.empty &&
            $from.parentOffset === $from.parent.content.size &&
            $from.parent.textContent.endsWith("\n")
        ) {
            return insertParagraphAt(view, $from.after(), {
                from: $from.pos - 1,
                to: $from.pos,
            });
        }
        return false;
    }

    if (!plain || !selection.empty || $from.depth !== 1) return false;
    if (
        event.key === "ArrowDown" &&
        $from.index(0) === state.doc.childCount - 1 &&
        !$from.parent.textContent.slice($from.parentOffset).includes("\n")
    ) return insertParagraphAt(view, state.doc.content.size);

    if (
        event.key === "ArrowUp" &&
        $from.index(0) === 0 &&
        !$from.parent.textContent.slice(0, $from.parentOffset).includes("\n")
    ) return insertParagraphAt(view, 0);

    return false;
}

/** Lets authors leave fenced code blocks via double Enter, edge arrows, Mod+Enter, or click below. */
export const codeBlockExitPlugin = $prose(() =>
    new Plugin({
        key: codeBlockExitKey,
        props: {
            handleKeyDown: handleCodeBlockKeyDown,
            handleDOMEvents: {
                mousedown(view, event) {
                    const e = event as MouseEvent;
                    const { doc } = view.state;
                    const lastDom = view.dom.lastElementChild;
                    if (
                        e.button !== 0 || e.target !== view.dom ||
                        doc.lastChild?.type.name !== "code_block" ||
                        !lastDom ||
                        e.clientY <= lastDom.getBoundingClientRect().bottom
                    ) return false;
                    e.preventDefault();
                    const inserted = insertParagraphAt(view, doc.content.size);
                    if (inserted) view.focus();
                    return inserted;
                },
            },
        },
    })
);
