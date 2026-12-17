import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";

const EMPTY_DOC_PLACEHOLDER = "输入正文，或输入 / 插入内容…";
const EMPTY_PARAGRAPH_PLACEHOLDER = "输入 / 插入内容…";

export const placeholderPluginKey = new PluginKey("editorPlaceholder");

/**
 * Adds subtle placeholder decorations for empty documents and the focused empty top-level paragraph.
 */
export const placeholderPlugin = $prose(() =>
    new Plugin({
        key: placeholderPluginKey,
        props: {
            decorations(state) {
                const { doc, selection } = state;
                if (
                    doc.childCount === 1 &&
                    doc.firstChild?.type.name === "paragraph" &&
                    doc.firstChild.content.size === 0
                ) {
                    return DecorationSet.create(doc, [
                        Decoration.node(0, doc.firstChild.nodeSize, {
                            class: "is-editor-empty",
                            "data-placeholder": EMPTY_DOC_PLACEHOLDER,
                        }),
                    ]);
                }

                if (
                    selection.empty &&
                    selection.$from.depth === 1 &&
                    selection.$from.parent.type.name === "paragraph" &&
                    selection.$from.parent.content.size === 0
                ) {
                    return DecorationSet.create(doc, [
                        Decoration.node(
                            selection.$from.before(1),
                            selection.$from.after(1),
                            {
                                class: "is-empty-node",
                                "data-placeholder": EMPTY_PARAGRAPH_PLACEHOLDER,
                            },
                        ),
                    ]);
                }

                return DecorationSet.empty;
            },
        },
    })
);
