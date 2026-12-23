import { assertEquals } from "@std/assert";
import {
    extractBacklinkSnippet,
    extractDocumentMetadata,
    extractTags,
    extractWikiLinks,
    normalizeLinkTarget,
    normalizeTag,
} from "./links-tags.ts";

Deno.test("links-tags: extracts CJK, Latin, hyphenated, and nested #tags", () => {
    const body = [
        "今天整理 #工作 和 #design-system，还有 #前端/React 与 #ai_2026。",
        "括号里（#灵感）和重复的 #WORK #工作 只保留一次。",
    ].join("\n");

    assertEquals(extractTags(body), [
        "工作",
        "design-system",
        "前端/react",
        "ai_2026",
        "灵感",
        "work",
    ]);
});

Deno.test("links-tags: ignores headings, pure numeric #123, URL fragments, and inline/fenced code", () => {
    const body = [
        "# 一级标题",
        "## 二级标题",
        "问题编号 #123 与 #0 与 #2026 应被忽略，但 #2026-plan 有效。",
        "网址 https://a.com#x 和 http://example.org/docs#section?a=1 应被忽略。",
        "Markdown 链接 [文档](https://a.com#frag) 和 <https://b.com#hash> 也忽略。",
        "文字粘连 foo#bar 和 C# 与 ##双井号 应被忽略。",
        "行内代码 `#inline-tag` 和 ``#double-code`` 与 `[[code-link]]` 忽略。",
        "",
        "```ts",
        "// #fenced-tag [[fenced-link]]",
        "const color = '#ff00aa';",
        "```",
        "",
        "~~~md",
        "#tilde-tag [[tilde-link]]",
        "~~~",
        "",
        '<span style="color:#abc">颜色属性</span>',
        "",
        "<div>",
        "#block-html-tag",
        "</div>",
        "",
        "真实标签：#保留",
    ].join("\n");

    const meta = extractDocumentMetadata(body);
    assertEquals(meta.tags, ["2026-plan", "保留"]);
    assertEquals(meta.links, []);
});

Deno.test("links-tags: extracts [[wikilinks]] with and without aliases and deduplicates", () => {
    const body = [
        "参考 [[设计系统]] 以及 [[架构方案|Arch Spec]]。",
        "重复引用 [[设计系统|另一个别名]] 与忽略大小写 [[架构方案]]。",
        "空链接 [[]] 和 [[   ]] 与 [[|只有别名]] 忽略。",
        "引用列表：",
        "- [[目标笔记]]",
        "> 见 [[引用块笔记|Quote]]",
    ].join("\n");

    assertEquals(extractWikiLinks(body), [
        { target: "设计系统", alias: null },
        { target: "架构方案", alias: "Arch Spec" },
        { target: "目标笔记", alias: null },
        { target: "引用块笔记", alias: "Quote" },
    ]);
});

Deno.test("links-tags: link text with tags still extracts while autolink URL fragments are ignored", () => {
    const body =
        "查看 [关于 #设计 的说明](https://example.com/path#ignored) 和 https://example.com#also-ignored";
    assertEquals(extractTags(body), ["设计"]);
});

Deno.test("links-tags: normalize helpers and backlink snippet extraction", () => {
    assertEquals(normalizeTag("  #Design-System  "), "design-system");
    assertEquals(normalizeTag("##工作"), "工作");
    assertEquals(normalizeLinkTarget("  Hello   World "), "hello world");

    const body = [
        "第一段没有提到目标。",
        "",
        "第二段明确提到了 [[知识图谱|KG]] 的设计思路。",
    ].join("\n");

    assertEquals(
        extractBacklinkSnippet(body, "知识图谱"),
        "第二段明确提到了 [[知识图谱|KG]] 的设计思路。",
    );
});

Deno.test("links-tags: extracts #tags, [[wikilinks]], and backlink snippets inside rich HTML tables", () => {
    const body = [
        "<table>",
        "<tbody>",
        '<tr><th colspan="2">项目 #规划</th></tr>',
        "<tr><td>参考 [[架构方案|Arch]]</td><td><code>#ignored-code</code></td></tr>",
        "</tbody>",
        "</table>",
    ].join("\n");

    assertEquals(extractTags(body), ["规划"]);
    assertEquals(extractWikiLinks(body), [{
        target: "架构方案",
        alias: "Arch",
    }]);
    assertEquals(
        extractBacklinkSnippet(body, "架构方案"),
        "参考 [[架构方案|Arch]]",
    );
});

Deno.test("links-tags: extractBacklinkSnippet fast path matches headings, tasks, blockquotes, skips fences/inline code, and centers long lines", () => {
    const fencedAndPlain = [
        "```md",
        "代码块里的 [[目标文档]] 必须忽略",
        "```",
        "",
        "~~~text",
        "波浪线围栏 [[目标文档]] 也要忽略",
        "~~~",
        "",
        "````md",
        "```",
        "四反引号内嵌三反引号 [[目标文档]] 仍须忽略",
        "```",
        "````",
        "",
        "- [ ] 真实待办引用 [[目标文档]] 的说明",
    ].join("\n");
    assertEquals(
        extractBacklinkSnippet(fencedAndPlain, "目标文档"),
        "真实待办引用 [[目标文档]] 的说明",
    );

    assertEquals(
        extractBacklinkSnippet("## 标题引用 [[目标文档]]", "目标文档"),
        "标题引用 [[目标文档]]",
    );
    assertEquals(
        extractBacklinkSnippet("> 引用块提到 [[目标文档|别名]]", "目标文档"),
        "引用块提到 [[目标文档|别名]]",
    );

    const inlineCodeFirst = [
        "行内代码 `[[目标文档]]` 需要跳过",
        "",
        "第二段真正引用了 [[目标文档]]",
    ].join("\n");
    assertEquals(
        extractBacklinkSnippet(inlineCodeFirst, "目标文档"),
        "第二段真正引用了 [[目标文档]]",
    );

    // Long line centering & ellipsis truncation
    const prefix = "前".repeat(120);
    const suffix = "后".repeat(120);
    const longLine = `${prefix} [[目标文档]] ${suffix}`;
    const snippet = extractBacklinkSnippet(longLine, "目标文档", 80);
    assertEquals(snippet.startsWith("…"), true);
    assertEquals(snippet.endsWith("…"), true);
    assertEquals(snippet.includes("[[目标文档]]"), true);
    assertEquals(snippet.length <= 82, true);

    // Fallback snippet when no match is found
    assertEquals(
        extractBacklinkSnippet("没有匹配链接", "目标文档", 140, "预计算摘要"),
        "预计算摘要",
    );

    // HTML table falls back cleanly to AST parsing
    const htmlTable =
        "<table><tbody><tr><td>表格中 [[目标文档]]</td></tr></tbody></table>";
    assertEquals(
        extractBacklinkSnippet(htmlTable, "目标文档"),
        "表格中 [[目标文档]]",
    );
});
