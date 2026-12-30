import { test } from "vitest";
import { assertEquals } from "@std/assert";
import ReactDOMServer from "react-dom/server";
import { withMounted } from "../../testing/react.ts";
import { NoteMarkdown } from "./NoteMarkdown.tsx";

test("NoteMarkdown: task controls stay focused and use the current handler and lock state", () =>
    withMounted(async ({ document, render, actFlush, mustQuery }) => {
        const calls: string[] = [];
        const tasks = (owner?: string) => (
            <div className="markdown">
                <NoteMarkdown
                    body="- [ ] Todo"
                    taskLockedTitle="Editing"
                    onToggleTask={owner
                        ? (i, checked) => calls.push(`${owner}:${i}:${checked}`)
                        : undefined}
                />
            </div>
        );
        await render(tasks("first"));
        const box = mustQuery<HTMLInputElement>("input");
        box.focus();
        await render(tasks("second"));
        assertEquals(document.activeElement === box, true);
        await actFlush(() => mustQuery("li").click());
        await render(tasks());
        assertEquals(mustQuery<HTMLInputElement>("input").disabled, true);
        assertEquals(mustQuery("input").title, "Editing");
        await actFlush(() => mustQuery("li").click());
        assertEquals(calls, ["second:0:true"]);
    }));

test("NoteMarkdown: renders single newline as br tag (remark-breaks)", () => {
    const markdown = "First line\nSecond line";
    const html = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body={markdown} />,
    );
    assertEquals(html.includes("First line<br/>"), true);
    assertEquals(html.includes("Second line"), true);
});

test("NoteMarkdown: renders GFM task lists with disabled checkboxes", () => {
    const markdown = "- [ ] Todo item\n- [x] Done item";
    const html = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body={markdown} />,
    );
    const checkboxes = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    assertEquals(checkboxes.length, 2);
    assertEquals(
        checkboxes.every((box) => /\sdisabled(=|\s|>)/.test(box)),
        true,
    );
    assertEquals(
        checkboxes.filter((box) => /\schecked(=|\s|>)/.test(box)).length,
        1,
    );
    assertEquals((html.match(/aria-label="[^"]+"/g) ?? []).length, 2);
});

test("NoteMarkdown: wraps table in focusable scroll region keeping native table display", () => {
    const markdown = "| Col 1 | Col 2 |\n|---|---|\n| Val 1 | Val 2 |";
    const html = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body={markdown} />,
    );
    assertEquals(html.includes('class="markdown-table-scroll"'), true);
    assertEquals(html.includes('role="region"'), true);
    assertEquals(html.includes('aria-label="表格"'), true);
    assertEquals(html.includes('tabindex="0"'), true);
    assertEquals(html.includes("<table"), true);
    assertEquals(html.includes("<th>Col 1</th>"), true);
    assertEquals(html.includes("<td>Val 1</td>"), true);
});

test("NoteMarkdown: sanitizes unsafe HTML and javascript links", () => {
    const markdown =
        "<script>alert('xss')</script>\n\n[malicious](javascript:alert('hack'))";
    const html = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body={markdown} />,
    );
    assertEquals(html.includes("<script>"), false);
    assertEquals(html.includes("javascript:"), false);
    assertEquals(html.includes("malicious"), true);
});

test("NoteMarkdown: applies safe external link props (target=_blank, rel=noopener noreferrer)", () => {
    const markdown = "[OpenAI](https://openai.com)";
    const html = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body={markdown} />,
    );
    assertEquals(html.includes('href="https://openai.com"'), true);
    assertEquals(html.includes('target="_blank"'), true);
    assertEquals(html.includes('rel="noopener noreferrer"'), true);
});

test("NoteMarkdown: renders code block with tabIndex for keyboard scrolling", () => {
    const markdown = "```ts\nconst x = 1;\n```";
    const html = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body={markdown} />,
    );
    assertEquals(html.includes("<pre"), true);
    assertEquals(html.includes('tabindex="0"'), true);
    assertEquals(html.includes('role="region"'), true);
    assertEquals(html.includes('aria-label="代码块"'), true);
    assertEquals(html.includes("<code"), true);
    assertEquals(html.includes("const x = 1;"), true);
});

test("NoteMarkdown: task checkboxes are interactive only when a toggle handler is provided", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body="- [ ] Todo" onToggleTask={() => {}} />,
    );
    assertEquals(html.includes("disabled="), false);
    assertEquals(html.includes("点击标记为已完成"), true);
});

test("NoteMarkdown: renders persisted safe <img> with width and strips malicious <img>", () => {
    const safeHtml = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body='<img src="https://example.com/pic.png" alt="demo" width="420">' />,
    );
    assertEquals(safeHtml.includes('src="https://example.com/pic.png"'), true);
    assertEquals(safeHtml.includes('alt="demo"'), true);
    assertEquals(safeHtml.includes('width="420"'), true);

    const maliciousHtml = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body='<img src="javascript:alert(1)" onerror="alert(1)" width="420">' />,
    );
    assertEquals(maliciousHtml.includes("javascript:"), false);
    assertEquals(maliciousHtml.includes("onerror"), false);
});

test("NoteMarkdown: renders whitelisted <span style> text color & highlight and strips unsafe style", () => {
    const safeHtml = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body='<span style="color: #dc2626; background-color: #fef08a">重点</span>' />,
    );
    assertEquals(safeHtml.includes("editor-text-style"), true);
    assertEquals(safeHtml.includes("color:#dc2626"), true);
    assertEquals(safeHtml.includes("background-color:#fef08a"), true);
    assertEquals(safeHtml.includes("重点"), true);

    const unsafeHtml = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body='<span style="background: url(javascript:alert(1))" onclick="alert(1)">危险</span>' />,
    );
    assertEquals(unsafeHtml.includes("javascript:"), false);
    assertEquals(unsafeHtml.includes("onclick"), false);
    assertEquals(unsafeHtml.includes("url("), false);
});

test("NoteMarkdown: renders safe rich HTML tables with spans, colgroup widths, scope, and strips XSS", () => {
    const md = [
        "<table>",
        '<colgroup><col style="width: 180px" /><col style="width: 240px" /></colgroup>',
        "<tbody>",
        '<tr><th scope="colgroup" colspan="2" style="text-align: center">合并表头<script>alert(1)</script></th></tr>',
        '<tr><td onclick="alert(2)"><a href="javascript:alert(3)">坏链</a></td><td style="text-align: right"><span style="color: #dc2626">红字</span></td></tr>',
        "</tbody>",
        "</table>",
    ].join("\n");

    const html = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown body={md} />,
    );
    assertEquals(html.includes('data-has-spans="true"'), true);
    assertEquals(html.includes('data-has-colwidth="true"'), true);
    assertEquals(
        html.includes('<col data-col-width="180" style="width:180px"/>'),
        true,
    );
    assertEquals(
        html.includes('<col data-col-width="240" style="width:240px"/>'),
        true,
    );
    assertEquals(html.includes('scope="colgroup"'), true);
    assertEquals(/colspan="2"/i.test(html), true);
    assertEquals(html.includes("text-align:center"), true);
    assertEquals(html.includes("text-align:right"), true);
    assertEquals(html.includes("color:#dc2626"), true);
    assertEquals(html.includes("<script>"), false);
    assertEquals(html.includes("onclick"), false);
    assertEquals(html.includes("javascript:"), false);
});

test("NoteMarkdown: transforms safe asset:// links to download URLs when documentId provided and blocks traversal or dot segments", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
        <NoteMarkdown
            documentId="doc-42"
            body='[report.pdf](asset://att-123 "attachment")\n\n[bad](asset://../secret)\n\n[dot](asset://.)'
        />,
    );
    assertEquals(
        html.includes('href="/api/documents/doc-42/assets/att-123"'),
        true,
    );
    assertEquals(html.includes("download"), true);
    assertEquals(html.includes("markdown-attachment-link"), true);
    assertEquals(html.includes("secret"), false);
    assertEquals(html.includes('/assets/."'), false);
    assertEquals(html.includes('href="#"'), true);
    assertEquals(html.includes('aria-disabled="true"'), true);
    assertEquals(html.includes('target="_blank"'), false);
});
