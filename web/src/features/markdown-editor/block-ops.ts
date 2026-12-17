import type { Node as ProseNode } from "@milkdown/prose/model";
import { closeHistory } from "@milkdown/prose/history";
import { TextSelection } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";

export interface TopLevelBlockInfo {
    index: number;
    pos: number;
    node: ProseNode;
}

/** Returns all top-level blocks with their document start positions. */
export function listTopLevelBlocks(doc: ProseNode): TopLevelBlockInfo[] {
    const blocks: TopLevelBlockInfo[] = [];
    let offset = 0;
    for (let i = 0; i < doc.childCount; i++) {
        const node = doc.child(i);
        blocks.push({ index: i, pos: offset, node });
        offset += node.nodeSize;
    }
    return blocks;
}

/** Finds the top-level block containing `pos`. */
export function getTopLevelBlockAtPos(
    doc: ProseNode,
    pos: number,
): TopLevelBlockInfo | null {
    if (doc.childCount === 0) return null;
    const clamped = Math.max(0, Math.min(doc.content.size, pos));
    let offset = 0;
    for (let i = 0; i < doc.childCount; i++) {
        const node = doc.child(i);
        const end = offset + node.nodeSize;
        if (clamped >= offset && clamped <= end) {
            return { index: i, pos: offset, node };
        }
        offset = end;
    }
    return null;
}

/**
 * Moves top-level block `fromIndex` to `targetIndex` (final 0-based index)
 * in a single atomic ProseMirror transaction.
 */
export function moveTopLevelBlock(
    view: EditorView,
    fromIndex: number,
    targetIndex: number,
): boolean {
    const { doc } = view.state;
    const count = doc.childCount;
    if (
        fromIndex < 0 || fromIndex >= count ||
        targetIndex < 0 || targetIndex >= count ||
        fromIndex === targetIndex
    ) {
        return false;
    }

    const blocks = listTopLevelBlocks(doc);
    const moving = blocks[fromIndex];
    if (!moving) return false;

    const tr = view.state.tr;
    tr.delete(moving.pos, moving.pos + moving.node.nodeSize);

    // Compute insertion position in the post-delete document.
    let insertPos = 0;
    let remainingIdx = 0;
    for (let i = 0; i < count; i++) {
        if (i === fromIndex) continue;
        if (remainingIdx === targetIndex) break;
        insertPos += blocks[i].node.nodeSize;
        remainingIdx++;
    }

    tr.insert(insertPos, moving.node);
    const nextSelection = TextSelection.near(
        tr.doc.resolve(Math.min(insertPos + 1, tr.doc.content.size)),
    );
    tr.setSelection(nextSelection);
    closeHistory(tr);
    view.dispatch(tr.scrollIntoView());
    return true;
}

/** Duplicates the top-level block at `index`, inserting the copy right after it. */
export function duplicateTopLevelBlock(
    view: EditorView,
    index: number,
): boolean {
    const blocks = listTopLevelBlocks(view.state.doc);
    const target = blocks[index];
    if (!target) return false;

    const insertPos = target.pos + target.node.nodeSize;
    const copy = target.node.copy(target.node.content);
    const tr = view.state.tr.insert(insertPos, copy);
    tr.setSelection(
        TextSelection.near(
            tr.doc.resolve(Math.min(insertPos + 1, tr.doc.content.size)),
        ),
    );
    closeHistory(tr);
    view.dispatch(tr.scrollIntoView());
    return true;
}

/** Inserts an empty paragraph before or after top-level block `index` and focuses it. */
export function insertParagraphNearBlock(
    view: EditorView,
    index: number,
    where: "before" | "after",
): boolean {
    const paragraphType = view.state.schema.nodes.paragraph;
    if (!paragraphType) return false;
    const blocks = listTopLevelBlocks(view.state.doc);
    const target = blocks[index];
    if (!target) return false;

    const insertPos = where === "before"
        ? target.pos
        : target.pos + target.node.nodeSize;
    const tr = view.state.tr.insert(insertPos, paragraphType.create());
    tr.setSelection(
        TextSelection.create(
            tr.doc,
            Math.min(insertPos + 1, tr.doc.content.size),
        ),
    );
    closeHistory(tr);
    view.dispatch(tr.scrollIntoView());
    view.focus();
    return true;
}

/** Deletes top-level block `index` (leaving an empty paragraph if it was the only block). */
export function deleteTopLevelBlock(
    view: EditorView,
    index: number,
): boolean {
    const { doc, schema } = view.state;
    const blocks = listTopLevelBlocks(doc);
    const target = blocks[index];
    if (!target) return false;

    const tr = view.state.tr;
    if (blocks.length === 1) {
        const paragraphType = schema.nodes.paragraph;
        if (!paragraphType) return false;
        tr.replaceWith(0, doc.content.size, paragraphType.create());
        tr.setSelection(TextSelection.create(tr.doc, 1));
    } else {
        tr.delete(target.pos, target.pos + target.node.nodeSize);
        const safePos = Math.min(target.pos, tr.doc.content.size);
        tr.setSelection(TextSelection.near(tr.doc.resolve(safePos)));
    }
    closeHistory(tr);
    view.dispatch(tr.scrollIntoView());
    return true;
}
