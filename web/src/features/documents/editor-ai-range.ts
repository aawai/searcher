import type { Node } from "@milkdown/prose/model";

// Textarea offsets count CRLF as one UTF-16 unit. Keep all downstream
// operations (including note references) in the original body coordinates.
export function sourceAiRange(body: string, start: number, end: number) {
    let cr = body.indexOf("\r\n");
    while (cr !== -1 && cr < end) {
        if (cr < start) start++;
        end++;
        cr = body.indexOf("\r\n", cr + 2);
    }
    return { start, end, bodySnapshot: body };
}

// In a sequence of plain paragraphs each pair of paragraph boundaries
// corresponds to exactly two newlines. Reject other Markdown layouts.
export function plainParagraphRange(doc: Node, from: number, to: number, body: string) {
    let offset = 0;
    for (let index = 0; index < doc.childCount; index++) {
        const block = doc.child(index);
        if (block.type.name !== "paragraph") return;
        if (index > 0) {
            if (!body.startsWith("\n\n", offset)) return;
            offset += 2;
        }
        for (let child = 0; child < block.childCount; child++) {
            const inline = block.child(child);
            if (!inline.isText || inline.marks.length || !body.startsWith(inline.text!, offset)) return;
            offset += inline.nodeSize;
        }
    }
    // A Markdown serializer may terminate the last paragraph with a newline.
    // It is outside the selectable node; never guess through other syntax.
    if (offset < body.length && !/^[\r\n]+$/u.test(body.slice(offset))) return;
    if (from >= 1 && to <= offset + 1 && from < to)
        return { start: from - 1, end: to - 1 };
}
