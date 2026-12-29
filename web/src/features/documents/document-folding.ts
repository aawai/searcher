import { Plugin, TextSelection } from "@milkdown/prose/state";
import {
    Decoration,
    DecorationSet,
    type EditorView,
} from "@milkdown/prose/view";
import { readingHeadings } from "./document-reading.ts";

/** View-only decorations; never change the Markdown, document or edit history. */
export function foldSections(
    view: EditorView,
    collapsed: ReadonlySet<number>,
    reveal: () => void,
) {
    const { doc, selection } = view.state;
    const headings = readingHeadings(doc);
    const decorations: Decoration[] = [];
    let moveTo: number | undefined;
    for (let i = 0; i < headings.length; i++) {
        if (!collapsed.has(i)) continue;
        const heading = headings[i];
        const start = heading.pos + doc.nodeAt(heading.pos)!.nodeSize;
        while (i + 1 < headings.length && headings[i + 1].level > heading.level)
            i++;
        const end = headings[i + 1]?.pos ?? doc.content.size;
        // A quote or list can straddle either boundary. Descend only into
        // those containers; decorate wholly covered blocks just once.
        doc.nodesBetween(start, end, (node, pos) => {
            if (pos < start || pos + node.nodeSize > end) return true;
            decorations.push(
                Decoration.node(pos, pos + node.nodeSize, {
                    class: "document-folded-block",
                }),
            );
            if (selection.to >= pos && selection.from < pos + node.nodeSize)
                moveTo = heading.pos + 1;
            return false;
        });
    }
    if (moveTo !== undefined) {
        view.dispatch(
            view.state.tr
                .setSelection(TextSelection.create(doc, moveTo))
                .setMeta("addToHistory", false),
        );
    }
    const set = DecorationSet.create(doc, decorations);
    const plugin = new Plugin({
        props: {
            decorations(state) {
                return state.doc === doc ? set : null;
            },
        },
        view: () => ({
            update(updated, prior) {
                const state = updated.state;
                if (
                    state.doc !== doc ||
                    (!state.selection.eq(prior.selection) &&
                        set.find(state.selection.from, state.selection.to)
                            .length)
                )
                    reveal();
            },
        }),
    });
    view.setProps({ plugins: [...(view.props.plugins ?? []), plugin] });
    return () => {
        if (!view.isDestroyed) {
            view.setProps({
                plugins: view.props.plugins?.filter(
                    (entry) => entry !== plugin,
                ),
            });
        }
    };
}
