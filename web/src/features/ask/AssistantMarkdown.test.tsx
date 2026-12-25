import { test } from "vitest";
import { act, isValidElement } from "react";
import { assert, assertEquals } from "@std/assert";
import { createRoot } from "react-dom/client";
import { withHappyDomRoot } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import {
    createHighlightLoader,
    HighlightedCode,
    renderHighlightedSpans,
} from "./HighlightedCode.tsx";
import {
    AssistantMarkdown,
} from "./AssistantMarkdownCore.tsx";
import { splitMarkdownBlocks } from "./markdown-blocks.ts";

async function flushHighlight(ms = 80) {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

test("HighlightedCode highlights recognized languages with safe React spans and degrades unknown languages", async () => {
    await withHappyDomRoot(async ({ root: container }) => {
        const root = createRoot(container);
        try {
            const tsCode = "export const answer = 42;\n";
            const unknownCode = "plain <script>alert(1)</script> text\n";
            act(() => {
                root.render(
                    <>
                        <HighlightedCode
                            className="language-typescript"
                            lang="typescript"
                            code={tsCode}
                        />
                        <HighlightedCode
                            className="language-unknownlang"
                            lang="unknownlang"
                            code={unknownCode}
                        />
                    </>,
                );
            });
            await flushHighlight(120);

            const codeBlocks = container.querySelectorAll("code");
            assertEquals(codeBlocks.length, 2);

            const tsBlock = codeBlocks[0];
            assertEquals(tsBlock.textContent, "export const answer = 42;\n");
            assert(
                tsBlock.querySelector(".hljs-keyword") !== null,
                "expected .hljs-keyword span in TypeScript code block",
            );
            assert(
                tsBlock.querySelector(".hljs-number") !== null,
                "expected .hljs-number span in TypeScript code block",
            );

            const unknownBlock = codeBlocks[1];
            assertEquals(
                unknownBlock.textContent,
                "plain <script>alert(1)</script> text\n",
            );
            assertEquals(unknownBlock.querySelector("script"), null);
            assertEquals(unknownBlock.querySelector(".hljs-keyword"), null);
        } finally {
            act(() => {
                root.unmount();
            });
        }
    });
});

test("renderHighlightedSpans clips overlapping and out-of-range spans without dropping text", () => {
    const out = renderHighlightedSpans("const a = 1;", [
        { from: 0, to: 5, className: "hljs-keyword" },
        { from: 3, to: 7, className: "hljs-title" },
        { from: 10, to: 99, className: "hljs-number" },
    ]);
    assert(Array.isArray(out));
    const segments = out.map((node) => {
        if (typeof node === "string") {
            return { type: "text", text: node };
        }
        assert(isValidElement<{ className?: string; children?: string }>(node));
        return {
            type: "span",
            className: node.props.className,
            text: node.props.children,
        };
    });
    assertEquals(segments, [
        { type: "span", className: "hljs-keyword", text: "const" },
        { type: "span", className: "hljs-title", text: " a" },
        { type: "text", text: " = " },
        { type: "span", className: "hljs-number", text: "1;" },
    ]);
    assertEquals(segments.map((s) => s.text).join(""), "const a = 1;");
});

test("createHighlightLoader retries after transient rejection and caches after success", async () => {
    let calls = 0;
    const fn = () => [];
    const load = createHighlightLoader(() => {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error("chunk 404"));
        return Promise.resolve(fn);
    });

    assertEquals(await load(), null);
    assertEquals(await load(), fn);
    assertEquals(await load(), fn);
    assertEquals(calls, 2);
});

test("splitMarkdownBlocks preserves fenced code blocks, tables, loose lists, and cross-block refs", () => {
    assertEquals(splitMarkdownBlocks(""), []);
    assertEquals(splitMarkdownBlocks("   \n\n  "), []);

    const doc = [
        "# 标题",
        "",
        "第一段。",
        "",
        "```typescript",
        "const a = 1;",
        "",
        "const b = 2;",
        "```",
        "",
        "| 列A | 列B |",
        "| --- | --- |",
        "| 1 | 2 |",
        "",
        "- item 1",
        "",
        "- item 2",
        "",
        "1. first",
        "",
        "2. second",
    ].join("\r\n");

    const blocks = splitMarkdownBlocks(doc);
    assertEquals(blocks.length, 6);
    assertEquals(blocks[0], "# 标题\n\n");
    assertEquals(blocks[1], "第一段。\n\n");
    assertEquals(blocks[2], "```typescript\nconst a = 1;\n\nconst b = 2;\n```\n\n");
    assertEquals(blocks[3], "| 列A | 列B |\n| --- | --- |\n| 1 | 2 |\n\n");
    assertEquals(blocks[4], "- item 1\n\n- item 2\n\n");
    assertEquals(blocks[5], "1. first\n\n2. second");

    // Tilde fence containing backticks stays intact.
    const tildeDoc = "~~~md\n```js\n1\n```\n\nmore\n~~~\n\nAfter";
    assertEquals(splitMarkdownBlocks(tildeDoc), [
        "~~~md\n```js\n1\n```\n\nmore\n~~~\n\n",
        "After",
    ]);

    // Reference links fall back to a single block so definitions resolve.
    const refDoc = "See [site][home].\n\n[home]: https://example.com";
    assertEquals(splitMarkdownBlocks(refDoc), [refDoc]);

    // Indented list continuation stays with its owning list item.
    const indentedList = "- head\n\n  continued\n\nOutside";
    assertEquals(splitMarkdownBlocks(indentedList), [
        "- head\n\n  continued\n\n",
        "Outside",
    ]);

    // Longer backtick fence ignores shorter inner fences.
    const nestedFence = "````md\n```ts\nconst x = 1;\n```\n````\n\nDone";
    assertEquals(splitMarkdownBlocks(nestedFence), [
        "````md\n```ts\nconst x = 1;\n```\n````\n\n",
        "Done",
    ]);
});

test("AssistantMarkdown keeps pre/code/table elements mounted with zero unmounts across streaming chunks", async () => {
    const source = [
        "# 流式稳定性报告",
        "",
        "前置说明段落。",
        "",
        "```typescript",
        "export interface Metric {",
        "    value: number;",
        "}",
        "",
        "export function double(n: number) {",
        "    return n * 2;",
        "}",
        "```",
        "",
        "| 模块 | 结果 |",
        "| :--- | :--- |",
        "| 代码块 | 零卸载 |",
        "| 表格 | 零卸载 |",
        "",
        "```sql",
        "SELECT id, title FROM documents LIMIT 10;",
        "```",
        "",
        "- 完成项一",
        "- 完成项二",
    ].join("\n");

    const chars = Array.from(source);
    const chunkCount = 120;
    const baseSize = Math.floor(chars.length / chunkCount);
    const remainder = chars.length % chunkCount;
    const prefixes: string[] = [];
    let offset = 0;
    for (let i = 0; i < chunkCount; i++) {
        offset += baseSize + (i < remainder ? 1 : 0);
        prefixes.push(chars.slice(0, offset).join(""));
    }

    await withMounted(async (ctx) => {
        const container = ctx.host;
        const seenPre = new Set<Element>();
        const seenCode = new Set<Element>();
        const seenTable = new Set<Element>();
        let preUnmounts = 0;
        let codeUnmounts = 0;
        let tableUnmounts = 0;

        for (const prefix of prefixes) {
            await ctx.render(<AssistantMarkdown text={prefix} />);
            for (const el of seenPre) {
                if (!container.contains(el)) preUnmounts += 1;
            }
            for (const el of seenCode) {
                if (!container.contains(el)) codeUnmounts += 1;
            }
            for (const el of seenTable) {
                if (!container.contains(el)) tableUnmounts += 1;
            }
            for (const el of container.querySelectorAll("pre")) {
                seenPre.add(el);
            }
            for (const el of container.querySelectorAll("code")) {
                seenCode.add(el);
            }
            for (const el of container.querySelectorAll("table")) {
                seenTable.add(el);
            }
        }
        await ctx.actFlush(() => {}, 20);

        assertEquals(preUnmounts, 0);
        assertEquals(codeUnmounts, 0);
        assertEquals(tableUnmounts, 0);
        assertEquals(seenPre.size, 2);
        assertEquals(seenTable.size, 1);
        assertEquals(container.querySelectorAll("pre").length, 2);
        assertEquals(container.querySelectorAll("table").length, 1);
        assertEquals(container.querySelectorAll("h1").length, 1);
        assertEquals(container.querySelectorAll("li").length, 2);
    });
});
