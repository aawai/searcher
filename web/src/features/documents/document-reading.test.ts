import { expect, test } from "vitest";
import { Schema } from "@milkdown/prose/model";
import { EditorState, TextSelection } from "@milkdown/prose/state";
import { withHappyDomRoot } from "../../testing/helpers.ts";
import { EditorView } from "@milkdown/prose/view";
import { foldSections } from "./document-folding.ts";
import { visitDocument } from "./document-navigation.tsx";
import {
    confirmReadingPoint,
    headingAt,
    readingHeadings,
    type ReadingPoint,
} from "./document-reading.ts";
import { resolveSection, sectionAnchors } from "./document-section.ts";

const schema = new Schema({
    nodes: {
        doc: { content: "block+" },
        heading: {
            group: "block",
            attrs: { level: { default: 1 } },
            content: "text*",
            toDOM: () => ["h1", 0],
        },
        paragraph: { group: "block", content: "text*", toDOM: () => ["p", 0] },
        blockquote: {
            group: "block",
            content: "block+",
            toDOM: () => ["blockquote", 0],
        },
        list: { group: "block", content: "item+", toDOM: () => ["ul", 0] },
        item: { content: "block+", toDOM: () => ["li", 0] },
        text: {},
    },
});
function chapter(name: string, content: string, level = 1) {
    return [
        schema.node("heading", { level }, schema.text(name)),
        schema.node("paragraph", null, schema.text(content)),
    ];
}

test("B07: inserted headings relocate by local content, never by old number, name or selection", () => {
    const blocks = Array.from({ length: 200 }, (_, i) =>
        chapter("预算", `第 ${i + 1} 章`),
    ).flat();
    const doc = schema.node("doc", null, blocks);
    const headings = readingHeadings(doc);
    const pos = headings[25].pos + 1;
    const point: ReadingPoint = {
        position: pos,
        offset: 13,
        section: headings[25].key,
        anchor: pos,
        head: pos + 1,
        fingerprint: "v1",
        version: 1,
        focused: true,
        source: false,
    };
    expect(
        confirmReadingPoint(point, 1, "v1", headings, doc.content.size),
    ).toEqual({ position: pos, exact: true });
    const after = (next: typeof blocks) => {
        const changed = schema.node("doc", null, next);
        const updated = readingHeadings(changed);
        const result = confirmReadingPoint(
            point,
            2,
            "v2",
            updated,
            changed.content.size,
        );
        return (
            result && {
                index: headingAt(updated, result.position),
                exact: result.exact,
            }
        );
    };
    expect(after([...chapter("前言", "新章"), ...blocks])).toEqual({
        index: 26,
        exact: false,
    });
    expect(after([...chapter("预算", "第 26 章"), ...blocks])).toBeNull();
    const duplicated = readingHeadings(
        schema.node("doc", null, [...chapter("预算", "第 26 章"), ...blocks]),
    );
    const ambiguous = { ...point, section: duplicated[0].key, position: 1 };
    expect(
        confirmReadingPoint(ambiguous, 2, "v2", headings, doc.content.size),
    ).toBeNull();
    expect(after(blocks.toSpliced(50, 2))).toBeNull();
    expect(
        after(blocks.toSpliced(50, 2, ...chapter("改名", "第 26 章"))),
    ).toBeNull();
});

test("formal section targets verify source context, reject ambiguous copies and ignore fenced headings", () => {
    const body =
        "# 预算\r\n\r\n第一季度\r\n\r\n预算\r\n===\r\n\r\n第二季度\r\n";
    const target = sectionAnchors(body)[1];
    expect(body.slice(target.offset)).toMatch(/^预算/);
    expect(
        resolveSection("```\n# 示例\n```\n\n# 前言\n\n" + body, target.key),
    ).toBe(2);
    expect(resolveSection(body + "\r\n" + body, target.key)).toBeNull();
    expect(
        resolveSection(body.replace("第二季度", "已删除"), target.key),
    ).toBeNull();
});

test("folding hides descendants only until the next peer, never editing the document", () =>
    withHappyDomRoot(async () => {
        const doc = schema.node("doc", null, [
            ...chapter("甲", "第一段"),
            ...chapter("细节", "第二段", 2),
            ...chapter("乙", "第三段"),
        ]);
        const view = new EditorView(null, {
            state: EditorState.create({
                doc,
                selection: TextSelection.create(
                    doc,
                    readingHeadings(doc)[1].pos + 1,
                ),
            }),
        });
        try {
            const unfold = foldSections(view, new Set([0]), () => {});
            expect(
                [...view.dom.querySelectorAll(".document-folded-block")].map(
                    (el) => el.textContent,
                ),
            ).toEqual(["第一段", "细节", "第二段"]);
            expect(view.state.selection.from).toBe(1);
            unfold();
            expect(view.dom.querySelector(".document-folded-block")).toBeNull();
            expect(view.state.doc).toBe(doc);
        } finally {
            view.destroy();
        }
    }));

test("folding nested headings follows outline order across list and quote boundaries", () =>
    withHappyDomRoot(async () => {
        const doc = schema.node("doc", null, [
            schema.node("blockquote", null, chapter("重复", "引用正文")),
            schema.node("list", null, [
                schema.node("item", null, chapter("重复", "子节正文", 2)),
                schema.node("item", null, chapter("重复", "同级正文")),
            ]),
            ...chapter("重复", "结尾"),
        ]);
        const view = new EditorView(null, {
            state: EditorState.create({ doc }),
        });
        try {
            const hidden = () =>
                [...view.dom.querySelectorAll(".document-folded-block")].map(
                    (el) => el.textContent,
                );
            const unfold = foldSections(view, new Set([0]), () => {});
            expect(hidden()).toEqual(["引用正文", "重复子节正文"]);
            unfold();
            foldSections(view, new Set([1, 2]), () => {});
            expect(hidden()).toEqual(["子节正文", "同级正文"]);
            expect(view.state.doc).toBe(doc);
        } finally {
            view.destroy();
        }
    }));

test("three back/forward trips retain separate visits; a new branch or account cannot restore stale entries", () => {
    let trail = visitDocument(
        { userId: "u", active: null, index: -1, visits: [] },
        "u",
        "a",
    );
    const first = trail.visits[0];
    trail = visitDocument(trail, "u", "b");
    const second = trail.visits[1];
    for (let i = 0; i < 3; i++) {
        trail = visitDocument({ ...trail, pending: first }, "u", "a");
        expect(trail.visits[trail.index]).toBe(first);
        trail = visitDocument({ ...trail, pending: second }, "u", "b");
        expect(trail.visits[trail.index]).toBe(second);
    }
    trail = visitDocument({ ...trail, pending: first }, "u", "a");
    expect(
        visitDocument(trail, "u", "c").visits.map((entry) => entry.id),
    ).toEqual(["a", "c"]);
    expect(visitDocument(trail, "v", "a").visits[0]).not.toBe(first);
});
