import { expect, test } from "vitest";
import { withDom } from "../../testing/helpers.ts";
import { selectedAnswer } from "./SelectionActions.tsx";

test("跨段及代码块的选区与偏移只计正文，忽略工具栏", async () => {
    await withDom(({ document }) => {
        const host = document.createElement("section");
        host.innerHTML = '<div data-answer-id="a"><p>前言</p>\n<div class="ask-codeblock"><div class="ask-codeblock__header"><span>TS</span><button>复制</button></div><pre><code><span>let</span> x</code></pre></div><p>结尾<br>下一行</p></div>';
        document.body.append(host);
        const range = document.createRange();
        const last = host.querySelector("p:last-child")!;
        range.setStart(host.querySelector("p")!.firstChild!, 1);
        range.setEnd(last.firstChild!, 1);
        expect(selectedAnswer(host, range)).toEqual({
            messageId: "a", text: "言\nlet x\n结", start: 1, end: 10,
        });
        range.selectNodeContents(last);
        expect(selectedAnswer(host, range)).toEqual({
            messageId: "a", text: "结尾\n下一行", start: 9, end: 15,
        });
        range.selectNodeContents(host.querySelector("button")!);
        expect(selectedAnswer(host, range)).toBeNull();
        const marker = document.createComment("boundary");
        last.append(marker, "SECRET-8741");
        range.setStart(last.firstChild!, 0);
        range.setEnd(marker, 0);
        expect(selectedAnswer(host, range)).toBeNull();
    });
});
