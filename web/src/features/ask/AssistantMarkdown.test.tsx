import { act, isValidElement } from "react";
import { assert, assertEquals } from "@std/assert";
import { createRoot } from "react-dom/client";
import { withHappyDomRoot } from "../../testing/helpers.ts";
import {
    createHighlightLoader,
    HighlightedCode,
    renderHighlightedSpans,
} from "./HighlightedCode.tsx";

async function flushHighlight(ms = 80) {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

Deno.test("HighlightedCode highlights recognized languages with safe React spans and degrades unknown languages", async () => {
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

Deno.test("renderHighlightedSpans clips overlapping and out-of-range spans without dropping text", () => {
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

Deno.test("createHighlightLoader retries after transient rejection and caches after success", async () => {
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
