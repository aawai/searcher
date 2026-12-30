import { test, expect } from "vitest";
import { useState } from "react";
import { Link } from "react-router-dom";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { PageHostProvider } from "../../app/page-host.tsx";
import {
    makeDocumentDto,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { ConfirmedAccountProvider } from "../../app/confirmed-account.tsx";
import { ArtifactList, ArtifactPanel, DocumentArtifacts } from "./ArtifactPanel.tsx";
import ArtifactPreview from "./ArtifactPreview.tsx";
import { buildNoteMarkdown } from "./save-to-note.ts";

test("成果：预览保留代码、表格、清单；用户脚本不得执行或请求外部图片", () =>
    withMounted(
        async (ctx) => {
            const body = [
                "# 评审",
                "|项目|结论|",
                "|---|---|",
                "|A|通过|",
                "",
                "- [x] 复核",
                "",
                "~~~html",
                "<script>evil()</script>",
                "~~~",
                "",
                "![图片](https://invalid.example/track)",
                "~~~svg",
                '<svg xmlns="http://www.w3.org/2000/svg" onload="evil()"><circle r="1" /></svg>',
                "~~~",
                "~~~mermaid",
                "flowchart TD",
                "A[</div><script>evil()</script>] --> B",
                "~~~",
            ].join("\n");
            await ctx.render(<ArtifactPreview body={body} />);
            expect(ctx.mustQuery("td").textContent).toBe("A");
            expect(
                ctx.mustQuery<HTMLInputElement>("input[type=checkbox]")
                    .disabled,
            ).toBe(true);
            expect(ctx.mustQuery("code").textContent).toContain(
                "<script>evil()",
            );
            expect(ctx.query("script,svg,img[src^=http]")).toBeNull();
            const svg = ctx.mustQuery<HTMLImageElement>('img[alt="SVG 图形"]');
            expect(decodeURIComponent(svg.src)).not.toContain("onload=");
            const frame = ctx.mustQuery<HTMLIFrameElement>("iframe");
            expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
            expect(frame.srcdoc).not.toContain("<script>evil()");
            expect(frame.srcdoc).toContain("default-src 'none'");
        },
        { url: "http://localhost/ask" },
    ));

test("只读成果保留预览和返回，不提供持久写入或改写", () =>
    withMounted(async (ctx) => {
        const events: boolean[] = [];
        await ctx.render(
            <ConfirmedAccountProvider>
                <EscapeLayerProvider>
                    <ArtifactPanel
                        open
                        messageId="answer"
                        content="原始报告"
                        onOpenChange={(open) => events.push(open)}
                        onOpenDocument={() => {}}
                    />
                </EscapeLayerProvider>
            </ConfirmedAccountProvider>,
        );
        await ctx.actFlush(async () => {
            await import("./ArtifactPreview.tsx");
        });
        expect(ctx.document.body.textContent).toContain("原始报告");
        const buttons = Array.from(ctx.document.querySelectorAll("button"));
        expect(buttons.map((b) => b.textContent)).not.toContain("创建");
        expect(ctx.query("textarea")).toBeNull();
        await ctx.actFlush(() =>
            buttons.find((b) => b.textContent === "返回对话")!.click(),
        );
        expect(events).toEqual([false]);
    }));

test("成果：返回对话后保留选区草稿；拒绝后不写入任何文档", async () => {
    const calls: string[] = [];
    await withMockFetch(
        async (input) => {
            calls.push(
                typeof input === "string"
                    ? input
                    : input instanceof URL
                      ? input.href
                      : input.url,
            );
            return okEnvelopeResponse(null);
        },
        () =>
            withMounted(async (ctx) => {
                function Harness() {
                    const [open, setOpen] = useState(true);
                    return (
                        <EscapeLayerProvider>
                            <button
                                type="button"
                                data-open="artifact"
                                onClick={() => setOpen(true)}
                            >
                                打开
                            </button>
                            <ArtifactPanel
                                open={open}
                                messageId="message"
                                content="原回答"
                                selectedText="回答"
                                onOpenChange={setOpen}
                                onOpenDocument={() => {}}
                            />
                        </EscapeLayerProvider>
                    );
                }
                await ctx.render(<Harness />);
                const field = () =>
                    ctx.mustQuery<HTMLTextAreaElement>("textarea");
                expect(field().value).toBe("回答");
                await ctx.actFlush(() => {
                    const input = field();
                    Object.getOwnPropertyDescriptor(
                        ctx.env.win.HTMLTextAreaElement.prototype,
                        "value",
                    )!.set!.call(input, "用户草稿");
                    input.dispatchEvent(
                        new ctx.env.win.Event("input", {
                            bubbles: true,
                        }) as unknown as Event,
                    );
                });
                const button = (label: string) =>
                    Array.from(ctx.document.querySelectorAll("button")).find(
                        (b) => b.textContent === label,
                    )!;
                await ctx.actFlush(() => button("返回对话").click());
                await ctx.actFlush(() => button("打开").click());
                expect(field().value).toBe("用户草稿");
                await ctx.actFlush(() => button("拒绝").click());
                await ctx.actFlush(() => button("打开").click());
                expect(field().value).toBe("回答");
                expect(calls).toEqual([]);
            }),
    );
});

test("从回答标记关联文档为决策只提交当前版本，不另存正文", async () => {
    const writes: unknown[] = [];
    await withMockFetch(async (url, init) => {
        if (init?.method === "POST") {
            writes.push({ url, data: JSON.parse(String(init.body)) });
            return okEnvelopeResponse({});
        }
        return okEnvelopeResponse([{
            id: "link", kind: "answer", documentId: "report", title: "报告",
            version: 2, currentVersion: 7, messageId: "reply", conversationId: "thread",
        }]);
    }, () => withMounted(async (ctx) => {
        await ctx.render(
            <EscapeLayerProvider>
                <ArtifactList messageId="reply" />
            </EscapeLayerProvider>,
        );
        const click = (label: string) => ctx.actFlush(() =>
            Array.from(ctx.document.querySelectorAll("button"))
                .find((button) => button.textContent === label)!.click(),
        );
        await click("管理成果与决策");
        expect(writes).toEqual([]);
        await click("标记为决策");
        expect(writes).toEqual([{
            url: expect.stringContaining("/api/ai/artifacts/mark"),
            data: { kind: "decision", documentId: "report", expectedVersion: 7, spaceId: null },
        }]);
    }));
});

test("文档跳回原回答以消息 ID 定位，不把标题或正文写入 URL", () =>
    withMockFetch(
        async () =>
            okEnvelopeResponse([
                {
                    id: "link",
                    kind: "answer",
                    documentId: "doc",
                    version: 1,
                    currentVersion: 2,
                    messageId: "message?1",
                    conversationId: "a/b",
                    conversationTitle: "私密对话",
                    title: "报告",
                },
            ]),
        () =>
            withMounted(async (ctx) => {
                const paths: string[] = [];
                await ctx.render(
                    <PageHostProvider
                        host={{
                            location: {
                                pathname: "/",
                                hash: "",
                                search: "",
                                state: null,
                                key: "test",
                            },
                            navigate: (to) => {
                                if (typeof to === "string") paths.push(to);
                            },
                            active: true,
                            narrow: false,
                            Link,
                        }}
                    >
                        <EscapeLayerProvider>
                            <DocumentArtifacts
                                document={makeDocumentDto({
                                    id: "doc",
                                    version: 2,
                                })}
                                onClose={() => {}}
                            />
                        </EscapeLayerProvider>
                    </PageHostProvider>,
                );
                const back = Array.from(
                    ctx.document.querySelectorAll("button"),
                ).find((b) => b.textContent?.includes("私密对话"))!;
                await ctx.actFlush(() => back.click());
                expect(paths).toEqual(["/ask/a%2Fb?message=message%3F1"]);
            }),
    ));

test("同一文档不同版本和选区不得被错误去重，旧引文不伪造页码", () => {
    const text = buildNoteMarkdown("结果", [
        {
            type: "document",
            title: "报告",
            documentId: "doc",
            version: 2,
            start: 10,
            end: 14,
        },
        {
            type: "document",
            title: "报告",
            documentId: "doc",
            version: 3,
            start: 2,
            end: 9,
        },
        { type: "document", documentId: "legacy", title: "旧记录" },
    ]);
    expect(text).toContain("doc · v2 · 字符 11–14");
    expect(text).toContain("doc · v3 · 字符 3–9");
    expect(text).toContain("旧记录（legacy）");
    expect(text).not.toContain("页");
});
