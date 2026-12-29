import { Schema } from "@milkdown/prose/model";
import { expect, test } from "vitest";
import { plainParagraphRange, sourceAiRange } from "./editor-ai-range.ts";

test("源码模式将 LF 选区与光标映射回原始 CRLF 正文", () => {
    const body = "甲\r\nabcdef\r\n乙";
    const range = sourceAiRange(body, 3, 6);
    expect(range.bodySnapshot).toBe(body);
    expect(body.slice(range.start, range.end)).toBe("bcd");
    expect(body.slice(0, range.start) + "新" + body.slice(range.end)).toBe("甲\r\na新ef\r\n乙");
    expect(sourceAiRange(body, 9, 9)).toMatchObject({ start: 11, end: 11 });
    expect(sourceAiRange(body, 1, 9)).toMatchObject({ start: 1, end: 11 });
});

const schema = new Schema({
    nodes: {
        doc: { content: "paragraph+" },
        paragraph: { content: "text*" },
        text: {},
    },
    marks: { strong: {} },
});

test("富文本仅忽略最后一段结束后的换行，不能引用未选择的尾部", () => {
    const doc = schema.node("doc", null, [schema.node("paragraph", null, schema.text("批准通过"))]);
    for (const tail of ["\n", "\r\n", "\n\n"]) {
        const body = "批准通过" + tail;
        expect(plainParagraphRange(doc, 1, 3, body)).toEqual({ start: 0, end: 2 });
        expect(plainParagraphRange(doc, 1, 6, body)).toBeUndefined();
    }
    expect(plainParagraphRange(doc, 1, 3, "批准通过\n未参与内容")).toBeUndefined();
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
