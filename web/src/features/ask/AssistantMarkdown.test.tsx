import { test, vi } from "vitest";
import { isValidElement } from "react";
import { assert, assertEquals } from "@std/assert";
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
import { ReadOnlyAnswer } from "./ReadOnlyAnswer.tsx";

test("ReadOnlyAnswer preserves formatted sources without mounting passive resources or unsafe links", async () => {
    const content = [
        "# 海岸",
        "",
        "> ![远端](https://media.example/remote) ![](/api/private)",
        "",
        "[![带链][image]](https://example.org/source)",
        "",
        "[危险](javascript:alert%281%29) [空]()",
        "",
        "| 位置 | 图片 |",
        "| --- | --- |",
        "| 岸边 | ![站内](/api/protected) |",
        "",
        '<picture><source srcset="https://media.example/2x"><img src="/api/raw"></picture>',
        "",
        "[image]: https://media.example/reference",
    ].join("\n");
    await withMounted(async (ctx) => {
        await ctx.render(<ReadOnlyAnswer content={content} />);
        const body = ctx.mustQuery("[data-ask-read-only]");
        assertEquals(body.querySelector("h1")?.textContent, "海岸");
        assertEquals(body.querySelector("blockquote p")?.textContent, "远端 图片未加载");
        assertEquals(body.querySelector("td:last-child")?.textContent, "站内");
        assertEquals(body.querySelector("img, picture, source, [src], [srcset], link"), null);
        assertEquals(body.querySelectorAll("a").length, 1);
        const link = ctx.mustQuery<HTMLAnchorElement>("a", body);
        assertEquals(link.textContent, "带链");
        assertEquals(link.href, "https://example.org/source");
        assertEquals(link.target, "_blank");
        assert(link.relList.contains("noreferrer"));
        assert(body.textContent?.includes("危险 空"));
    });
});

test("AssistantMarkdown read-only mode never creates SVG previews and ordinary chat still previews", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>';
    const text = ["svg", "xml", ""].map((lang) =>
        ["```" + lang, svg, "```"].join("\n")
    ).join("\n\n") + "\n\n![原图](/api/image)";
    await withMounted(async (ctx) => {
        const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
        try {
            await ctx.render(<AssistantMarkdown text={text} readOnly />);
            assertEquals(create.mock.calls.length, 0);
            assertEquals(ctx.query("img, svg image, .ask-svg-preview__tabs"), null);
            assertEquals(
                Array.from(ctx.host.querySelectorAll("pre code"), (node) => node.textContent),
                Array(3).fill(svg + "\n"),
            );
            await ctx.render(<AssistantMarkdown text={text} />);
            assertEquals(ctx.mustQuery("img[alt='原图']").getAttribute("src"), "/api/image");
            assertEquals(ctx.mustQuery(".ask-svg-preview__img").getAttribute("src"), "blob:preview");
        } finally {
            create.mockRestore();
        }
    });
});

test("ReadOnlyAnswer copies the original Markdown independently of native selection and reports denial", async () => {
    await withMounted(async (ctx) => {
        const content = "回答**重点**与 ![图](/private)";
        const writeText = vi.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValue(undefined);
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        await ctx.render(<ReadOnlyAnswer content={content} />);
        const button = ctx.mustQuery("[data-ask-action='copy-comparison-answer']");
        await ctx.actFlush(() => button.click());
        assert(ctx.mustQuery("[role=alert]").textContent?.includes("手动复制"));
        await ctx.actFlush(() => button.click());
        assertEquals(ctx.query("[role=alert]"), null);
        assertEquals(ctx.mustQuery("[role=status]").textContent, "已复制");
        assertEquals(writeText.mock.calls[1], [content]);
        const range = ctx.document.createRange();
        range.selectNodeContents(ctx.mustQuery("strong"));
        const selection = ctx.document.getSelection()!;
        selection.addRange(range);
        const copy = new window.Event("copy", { bubbles: true, cancelable: true });
        ctx.mustQuery("strong").dispatchEvent(copy);
        assertEquals(copy.defaultPrevented, false);
        assertEquals(selection.toString(), "重点");
        assertEquals(writeText.mock.calls.length, 2);
    });
});

test("code wrap stays local through streaming and copies the latest unwrapped source", async () => {
    await withMounted(async (ctx) => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        const prefix = "  const site = '" + "coast/".repeat(30);
        const raw = prefix + "';  \n\tinspect(site);";
        const render = (code: string) => ctx.render(
            <AssistantMarkdown text={["```ts", code, "```", "", "```", "plain", "```"].join("\n")} />,
        );
        await render(prefix);
        const wrap = ctx.mustQuery("[data-ask-action=wrap-code]");
        const pre = ctx.mustQuery("pre");
        await ctx.actFlush(() => wrap.click());
        await render(raw);
        await ctx.actFlush(() => vi.dynamicImportSettled());
        assertEquals(wrap.getAttribute("aria-pressed"), "true");
        assertEquals(pre.dataset.wrap, "true");
        assertEquals(pre.textContent, raw + "\n");
        assertEquals(ctx.host.querySelectorAll("pre")[1].dataset.wrap, "false");
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-action=copy-code]").click());
        assertEquals(writeText.mock.calls, [[raw]]);
        await ctx.actFlush(() => wrap.click());
        assertEquals(pre.dataset.wrap, "false");
    });
});

test("SVG source mode wraps without changing the original code or enabling read-only previews", async () => {
    await withMounted(async (ctx) => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        const raw = '<svg xmlns="http://www.w3.org/2000/svg">  <circle r="2" /> </svg>';
        const text = ["```svg", raw, "```"].join("\n");
        await ctx.render(<AssistantMarkdown text={text} />);
        assertEquals(ctx.query("[data-ask-action=wrap-code]"), null);
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-action=svg-code]").click());
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-action=wrap-code]").click());
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-action=svg-preview]").click());
        assertEquals(ctx.query("pre"), null);
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-action=svg-code]").click());
        assertEquals(ctx.mustQuery("pre").dataset.wrap, "true");
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-action=copy-code]").click());
        await ctx.render(<AssistantMarkdown text={text} readOnly />);
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-action=wrap-code]").click());
        assertEquals(ctx.query("img, [data-ask-action=svg-preview]"), null);
        assertEquals(ctx.mustQuery("pre").dataset.wrap, "true");
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-action=copy-code]").click());
        assertEquals(writeText.mock.calls, [[raw], [raw]]);
    });
});

test("table and code update their remaining directions when only the streamed content changes width", async () => {
    await withMounted(async (ctx) => {
        const resized = new Map<Element, () => void>();
        vi.stubGlobal("ResizeObserver", class {
            private targets = new Set<Element>();
            private callback: () => void;
            constructor(callback: () => void) {
                this.callback = callback;
            }
            observe(target: Element) {
                this.targets.add(target);
                resized.set(target, this.callback);
            }
            disconnect() {
                for (const target of this.targets) resized.delete(target);
            }
        });
        try {
            await ctx.render(<AssistantMarkdown text={"| A | B |\n|---|---|\n| c | d |\n\n```\nabc\n```"} />);
            for (const kind of ["code", "table"]) {
                const scroller = ctx.mustQuery(`[data-ask-scroll=${kind}]`);
                const wrap = scroller.parentElement!;
                const content = scroller.firstElementChild!;
                assertEquals(scroller.tabIndex, 0);
                let width = 360;
                Object.defineProperties(scroller, {
                    clientWidth: { value: 200 },
                    scrollWidth: { get: () => width },
                });
                resized.get(content)!();
                assertEquals(wrap.dataset.overflowRight, "true");
                scroller.scrollLeft = 160;
                scroller.dispatchEvent(new window.Event("scroll"));
                assertEquals(wrap.dataset.overflowLeft, "true");
                assertEquals(wrap.dataset.overflowRight, undefined);
                width = 480;
                resized.get(content)!();
                assertEquals(wrap.dataset.overflowRight, "true");
                width = 200;
                resized.get(content)!();
                assertEquals(wrap.dataset.overflowLeft, undefined);
                assertEquals(wrap.dataset.overflowRight, undefined);
            }
            await ctx.render(<AssistantMarkdown text="done" />);
            assertEquals(resized.size, 0);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

test("streaming text preserves a native selection and its copy action inside the changed paragraph", async () => {
    await withMounted(async (ctx) => {
        const text = "第二段的灯塔观测记录";
        const render = (suffix: string) => ctx.render(
            <AssistantMarkdown text={"第一段。\n\n" + text + suffix} readOnly />,
        );
        await render("");
        const paragraph = ctx.mustQuery("p:last-child");
        const node = paragraph.firstChild!;
        const selection = ctx.document.getSelection()!;
        selection.setBaseAndExtent(node, 4, node, 8);
        for (const suffix of ["：", "：风向", "：风向东北。\n\n下一段"]) {
            await render(suffix);
            assertEquals(selection.toString(), "灯塔观测");
        }
        const copy = new window.Event("copy", { bubbles: true, cancelable: true });
        paragraph.dispatchEvent(copy);
        assertEquals(copy.defaultPrevented, false);
    });
});

test("HighlightedCode highlights recognized languages with safe React spans and degrades unknown languages", async () => {
    await withMounted(async (ctx) => {
        const tsCode = "export const answer = 42;\n";
        const unknownCode = "plain <script>alert(1)</script> text\n";
        await ctx.render(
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
        await ctx.actFlush(() => vi.dynamicImportSettled());

        const codeBlocks = ctx.host.querySelectorAll("code");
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
        await ctx.actFlush(() => vi.dynamicImportSettled());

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
