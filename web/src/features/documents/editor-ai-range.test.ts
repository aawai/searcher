import { Schema } from "@milkdown/prose/model";
import { expect, test } from "vitest";
import { plainParagraphRange } from "./editor-ai-range.ts";

const schema = new Schema({
    nodes: {
        doc: { content: "paragraph+" },
        paragraph: { content: "text*" },
        text: {},
    },
    marks: { strong: {} },
});

test("富文本选区不能误定位到另一个纯文本段落", () => {
    const plain = schema.node("paragraph", null, schema.text("批准通过"));
    const marked = schema.node("paragraph", null, [
        schema.text("批准"),
        schema.text("通过", [schema.mark("strong")]),
    ]);
    const rich = schema.node("doc", null, [marked, plain]);
    expect(plainParagraphRange(rich, 1, 5, "批准**通过**\n\n批准通过")).toBeUndefined();
    const repeated = schema.node("doc", null, [plain, plain]);
    expect(plainParagraphRange(repeated, 7, 11, "批准通过\n\n批准通过"))
        .toEqual({ start: 6, end: 10 });
});
