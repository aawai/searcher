import { expect, test, vi } from "vitest";
import { CarryChoices } from "./ContextChoices.tsx";
import { ContextInspector } from "./ContextInspector.tsx";
import { ContextManifest, MessageEvidence } from "./MessageEvidence.tsx";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMounted } from "../../testing/react.ts";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import type { ContextPreview } from "@shared/ai/context.ts";
import { makeAiMessage, setInputValue } from "./test-helpers.ts";
import { summaryPath, summaryCandidate } from "./ContextSummary.tsx";

const conversation = {
    id: "c-1",
    userId: "u",
    title: "分支",
    createdAt: 1,
    updatedAt: 2,
    historyEnabled: true,
    revision: 3,
    branchRevision: 5,
    activeLeafMessageId: "a",
};
const preview: ContextPreview = {
    previewId: "new",
    price: "人工费率：每百万输入 2 元",
    references: [
        { type: "message", id: "old-q", conversationId: "old", title: "同名" },
        { type: "document", id: "doc", title: "同名" },
    ],
    mode: "normal",
    reading: "relevant",
    estimatedTokens: 42,
    reservedTokens: 200,
    capacity: null,
    expectedCalls: 1,
    recipient: "Provider",
    model: "M",
    historyIds: [],
    memories: [],
    coverage: [],
    citations: [],
    retrieved: [],
    disclosure: [],
    excluded: [],
    permitted: [],
    problems: [],
};

test("摘要只摘录已加载的活动链可见消息，拒绝未知叶、断链、旧协议和隐藏推理", async () => {
    const messages = [
        makeAiMessage({ id: "q", role: "user", content: "公开问题" }),
        makeAiMessage({
            id: "hidden",
            role: "user",
            content: "排除",
            excluded: true,
            parentMessageId: "q",
        }),
        makeAiMessage({
            id: "other",
            role: "assistant",
            content: "另一分支",
            parentMessageId: "q",
        }),
        makeAiMessage({
            id: "legacy",
            role: "user",
            content: "<referenced_notes>\n[引用笔记 1] 绝密",
            parentMessageId: "hidden",
        }),
        makeAiMessage({
            id: "a",
            role: "assistant",
            content: "<think>隐私</think>公开答案",
            parentMessageId: "legacy",
        }),
    ];
    const path = summaryPath(conversation, messages)!;
    expect(summaryCandidate(path, "a")).toBe("提问：公开问题\n回答：公开答案");
    expect(summaryCandidate(path, "q")).toBe("提问：公开问题");
    expect(summaryCandidate([
        { ...path[0], content: "敏感原文", projection: "预算 first" },
        { ...path.at(-1)!, content: "隐藏正文", projection: "" },
    ], "a")).toBe("提问：预算 first");
    expect(
        summaryPath(
            { ...conversation, activeLeafMessageId: "unknown" },
            messages,
        ),
    ).toBeNull();
    expect(summaryPath(conversation, messages.slice(1))).toBeNull();
    expect(
        summaryPath(conversation, [
            { ...messages[0], unloaded: true },
            ...messages.slice(1),
        ]),
    ).toBeNull();
});

test("旧文档快照不可跨对话，仍可携带当前快照", async () => {
    const carry = vi.fn();
    const references = [true, false].map((updated) => ({
        type: "document" as const, id: updated ? "old" : "current",
        policy: "snapshot" as const, title: "合同", version: 1, updated,
    }));
    await withMounted(async (ctx) => {
        await ctx.render(<CarryChoices preview={{ ...preview, references }}
            items={references.map(({ type, id, policy, version }) => ({ type, id, policy, version }))}
            onCarry={carry} />);
        expect(ctx.host.textContent).toContain("重新选择");
        for (const el of ctx.host.querySelectorAll<HTMLElement>('[role="checkbox"]'))
            await ctx.actFlush(() => el.click());
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>("button:last-child").click());
        expect(carry.mock.calls[0][0].references).toEqual([
            { type: "document", id: "current", policy: "once", version: 1 },
        ]);
    });
});
test("另开临时对话只携带明确选择的版本，不隐式复制固定背景或摘要", async () => {
    const carry = vi.fn();
    await withMounted(async (ctx) => {
        await ctx.render(
            <CarryChoices
                items={[
                    {
                        type: "document",
                        id: "doc",
                        version: 4,
                        policy: "follow",
                    },
                    { type: "message", id: "private" },
                ]}
                background="private"
                onCarry={carry}
            />,
        );
        const temporary = ctx.mustQuery<HTMLButtonElement>("button:last-child");
        await ctx.actFlush(() => temporary.click());
        expect(carry).not.toHaveBeenCalled();
        await ctx.actFlush(() => ctx.mustQuery('[role="checkbox"]').click());
        await ctx.actFlush(() => temporary.click());
        expect(carry).toHaveBeenCalledWith(
            {
                references: [
                    { type: "document", id: "doc", version: 4, policy: "once" },
                ],
                mode: "normal",
            },
            true,
        );
    });
});

test("携带排版选段另开对话时同时携带原回答排除标识", async () => {
    const carry = vi.fn();
    await withMounted(async (ctx) => {
        await ctx.render(<CarryChoices items={[]} background="仅本次" excerptBackground="选中内容" excerptMessageIds={["answer"]} onCarry={carry} />);
        await ctx.actFlush(() => ctx.mustQuery('[role="checkbox"]').click());
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>(".ask-context-row button:last-child").click());
        expect(carry).toHaveBeenCalledWith({ references: [], mode: "normal", excerptBackground: "选中内容", excerptMessageIds: ["answer"] }, true);
    });
});

test("关闭不请求，草稿变化废弃过时预览，未授权时不擅自打开联网", async () => {
    const calls: string[] = [];
    const first = Promise.withResolvers<Response>();
    const publish = vi.fn();
    await withMockFetch(
        async (path, init) => {
            calls.push(requestPath(path));
            const body = (await new Response(init?.body).json());
            expect(body.tools.webSearch).toBe(false);
            return body.message === "old"
                ? first.promise
                : okEnvelopeResponse(preview);
        },
        () =>
            withMounted(async (ctx) => {
                const view = (message: string) => (
                    <EscapeLayerProvider>
                        <ContextInspector
                            conversation={null}
                            messages={[]}
                            request={{ message, tools: { webSearch: false } }}
                            epoch={0}
                            onPreview={publish}
                            onChange={vi.fn()}
                            onRefresh={vi.fn()}
                            onOpenMessage={vi.fn()}
                            onOpenDocument={vi.fn()}
                            onCarry={vi.fn()}
                        />
                    </EscapeLayerProvider>
                );
                await ctx.render(view("old"));
                expect(calls).toEqual([]);
                expect(ctx.mustQuery('[data-ask-action="context"]').getAttribute("aria-label")).toBe("高级上下文，发送范围");
                await ctx.actFlush(() =>
                    ctx.mustQuery('[data-ask-action="context"]').click(),
                );
                await ctx.actFlush(() => {}, 210);
                await ctx.render(view("new"));
                await ctx.actFlush(() => {}, 210);
                await ctx.actFlush(() =>
                    first.resolve(
                        okEnvelopeResponse({ ...preview, previewId: "old", price: "历史报价" }),
                    ),
                );
                expect(calls).toEqual([
                    "/api/ai/context/preview",
                    "/api/ai/context/preview",
                ]);
                expect(publish.mock.calls.filter(([p]) => p)).toEqual([
                    [preview],
                ]);
                expect(ctx.document.body.textContent).toContain("Provider");
                expect(ctx.document.body.textContent).not.toContain(preview.price);
                expect(ctx.document.body.textContent).not.toContain("历史报价");
                expect(ctx.document.body.textContent).toContain("当前配置不允许联网搜索");
                await ctx.render(view("edited"));
                await ctx.actFlush(() => {}, 210);
                expect(ctx.document.body.textContent).toContain("问题已变化");
            }),
    );
});

test("固定文档快照沿用审核版本和两个对话修订，不自动调用模型", async () => {
    const changes = vi.fn();
    const writes: unknown[] = [];
    const background = { revision: 3, references: [], summary: null };
    await withMockFetch(
        async (path, init) => {
            if (requestPath(path) === "/api/ai/context/preview")
                return okEnvelopeResponse({
                    ...preview,
                    references: [
                        {
                            type: "document",
                            id: "doc",
                            title: "文档",
                            version: 8,
                        },
                    ],
                });
            expect(requestPath(path)).toBe("/api/ai/conversations/c-1/context");
            if (init?.method === "PATCH")
                writes.push((await new Response(init.body).json()));
            return okEnvelopeResponse(background);
        },
        () =>
            withMounted(async (ctx) => {
                await ctx.render(
                    <EscapeLayerProvider>
                        <ContextInspector
                            conversation={conversation}
                            messages={[]}
                            request={{
                                message: "",
                                conversationId: "c-1",
                                context: {
                                    references: [
                                        { type: "document", id: "doc" },
                                    ],
                                },
                            }}
                            epoch={0}
                            onPreview={vi.fn()}
                            onChange={changes}
                            onRefresh={vi.fn()}
                            onOpenMessage={vi.fn()}
                            onOpenDocument={vi.fn()}
                            onCarry={vi.fn()}
                        />
                    </EscapeLayerProvider>,
                );
                await ctx.actFlush(() =>
                    ctx.mustQuery('[data-ask-action="context"]').click(),
                );
                await ctx.actFlush(() => {}, 210);
                expect(writes).toEqual([]);
                await ctx.actFlush(() =>
                    ctx.mustQuery('[data-ask-action="pin-context"]').click(),
                );
                expect(writes).toEqual([
                    {
                        expectedRevision: 3,
                        expectedBranchRevision: 5,
                        references: [
                            {
                                type: "document",
                                id: "doc",
                                version: 8,
                                policy: "snapshot",
                            },
                        ],
                    },
                ]);
                expect(changes).toHaveBeenCalledWith({ references: [] });
            }),
    );
});

test("同名文档、消息与原始证据按独立 ID、版本定位，未打开证据不加载原文", async () => {
    const paths: string[] = [];
    const open = vi.fn(),
        doc = vi.fn();
    await withMockFetch(
        async (url) => {
            paths.push(requestPath(url));
            return okEnvelopeResponse({
                version: { sourceId: "source/1", versionId: "wrong", title: "另一版本" },
                history: [],
                chunks: [{ chunkId: "chunk", text: "错版原文" }],
            });
        },
        () =>
            withMounted(async (ctx) => {
                const {
                    previewId: _id,
                    permitted: _permitted,
                    excluded: _excluded,
                    disclosure: _disclosure,
                    problems: _problems,
                    ...context
                } = preview;
                await ctx.render(
                    <EscapeLayerProvider>
                        <MessageEvidence
                            parts={[{ type: "tool-result", toolName: "webSearch", callId: "1", result: null, error: "timeout" }]}
                            context={{
                                ...context,
                                citations: [
                                    {
                                        title: "同名",
                                        key: "E1",
                                        chunkId: "chunk",
                                        sourceId: "source/1",
                                        versionId: "version/2",
                                        version: 2,
                                        start: 0,
                                        end: 4,
                                        location: "段落 A",
                                        generated: false,
                                    },
                                ],
                            }}
                            onOpenMessage={open}
                            onOpenDocument={doc}
                            onReanalyze={vi.fn()}
                        />
                    </EscapeLayerProvider>,
                );
                await ctx.actFlush(() =>
                    ctx.mustQuery("[data-ask-evidence] summary").click(),
                );
                await ctx.actFlush(() =>
                    ctx.mustQuery('[data-ask-reference="doc"]').click(),
                );
                await ctx.actFlush(() =>
                    ctx.mustQuery('[data-ask-reference="old-q"]').click(),
                );
                expect(ctx.host.textContent).toContain("联网搜索 · 失败");
                expect(ctx.host.textContent).toContain("最终引用 · 1");
                expect(doc).toHaveBeenCalledWith("doc");
                expect(open).toHaveBeenCalledWith("old", "old-q");
                expect(paths).toEqual([]);
                await ctx.actFlush(() =>
                    ctx.mustQuery('[data-ask-chunk="chunk"]').click(),
                );
                expect(paths).toEqual([
                    "/api/ai/sources/source%2F1/version%2F2",
                ]);
                expect(ctx.document.body.textContent).toContain("资料或版本不匹配");
                expect(ctx.document.body.textContent).not.toContain("错版原文");
            }),
    );
});

test("同一文档的快照不替代本次勾选的新版，跟随资料使用本次预览的实际版本", async () => {
    const carry = vi.fn();
    const current: ContextPreview = {
        ...preview,
        references: [
            {
                type: "document",
                id: "d",
                title: "合同",
                version: 1,
                policy: "snapshot",
            },
            {
                type: "document",
                id: "d",
                title: "合同",
                version: 2,
                policy: "once",
            },
            {
                type: "source",
                id: "s",
                title: "旧附件",
                version: 1,
                versionId: "v1",
                selectedVersionId: "v1",
                revision: 1,
                policy: "snapshot",
                historical: true,
            },
            {
                type: "source",
                id: "s",
                title: "新附件",
                version: 2,
                versionId: "v2",
                selectedVersionId: "v1",
                revision: 3,
                policy: "follow",
                updated: true,
                historical: false,
            },
        ],
    };
    await withMounted(async (ctx) => {
        await ctx.render(
            <CarryChoices
                preview={current}
                items={[
                    { type: "document", id: "d", version: 2 },
                    {
                        type: "source",
                        id: "s",
                        versionId: "v1",
                        revision: 1,
                        policy: "follow",
                    },
                ]}
                onCarry={carry}
            />,
        );
        for (const el of ctx.host.querySelectorAll<HTMLElement>(
            '[role="checkbox"]',
        ))
            await ctx.actFlush(() => el.click());
        await ctx.actFlush(() =>
            ctx.mustQuery<HTMLButtonElement>("button:last-child").click(),
        );
        expect(carry.mock.calls[0][0].references).toMatchObject([
            { type: "document", id: "d", policy: "once", version: 2 },
            {
                type: "source",
                id: "s",
                policy: "once",
                versionId: "v2",
                revision: 3,
            },
        ]);
        await ctx.render(
            <ContextManifest
                context={current}
                onOpenMessage={vi.fn()}
                onOpenDocument={vi.fn()}
            />,
        );
        expect(ctx.host.textContent).toContain("旧附件 v1 · 历史版本");
        expect(ctx.host.textContent).toContain("新附件 v2 · 已跟随更新");
        expect(ctx.host.textContent).not.toContain("新附件 v2 · 历史版本");
    });
});

test("刷新核对保留手工摘要，分支变化要求重新核对", async () => {
    await withMockFetch(async (input) => okEnvelopeResponse(requestPath(input).endsWith("/context")
        ? { revision: 3, references: [], summary: null } : preview), () => withMounted(async (ctx) => {
        const fallback = { current: null as HTMLButtonElement | null };
        const render = (branchRevision: number, background = "") => ctx.render(
            <EscapeLayerProvider>
                <button ref={fallback}>更多对话操作</button>
                <ContextInspector conversation={{ ...conversation, branchRevision }}
                    messages={[makeAiMessage({ id: "a", role: "assistant" })]}
                    hideWhenEmpty fallbackFocus={fallback}
                    request={{ message: "", conversationId: conversation.id, context: { background } }} epoch={0}
                    onPreview={vi.fn()} onChange={vi.fn()} onRefresh={vi.fn()}
                    onOpenMessage={vi.fn()} onOpenDocument={vi.fn()} onCarry={vi.fn()} />
            </EscapeLayerProvider>,
        );
        await render(5, "背景");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="context"]').click());
        const details = [...ctx.document.querySelectorAll("details")].find((d) => d.textContent?.includes("阶段摘要"))!;
        await ctx.actFlush(() => {
            details.open = true;
            details.dispatchEvent(new Event("toggle"));
        });
        const textarea = details.querySelector<HTMLTextAreaElement>('textarea[aria-label="审阅阶段摘要"]')!;
        await ctx.actFlush(() => setInputValue(textarea, "手工摘要", ctx.env.win));
        await render(5);
        expect(ctx.host.querySelector('[data-ask-action="context"]')).toBeNull();
        expect(textarea.isConnected).toBe(true);
        for (const open of [false, true]) {
            await ctx.actFlush(() => {
                details.open = open;
                details.dispatchEvent(new Event("toggle"));
            });
        }
        expect(details.querySelector<HTMLTextAreaElement>('textarea[aria-label="审阅阶段摘要"]')?.value).toBe("手工摘要");
        await ctx.actFlush(() => [...ctx.document.querySelectorAll("button")].find((b) => b.textContent === "刷新核对")!.click());
        expect(details.querySelector<HTMLTextAreaElement>('textarea[aria-label="审阅阶段摘要"]')?.value).toBe("手工摘要");
        await render(6);
        expect(details.textContent).toContain("请重新核对");
        expect(details.querySelector<HTMLTextAreaElement>('textarea[aria-label="审阅阶段摘要"]')).toBeNull();
        const done = [...ctx.document.querySelectorAll("button")].find((b) => b.textContent === "完成")!;
        await ctx.actFlush(() => {
            done.focus();
            done.click();
        });
        expect(ctx.document.activeElement).toBe(fallback.current);
    }));
});


test("全文分析展示获准的调用总上限，普通预览保留估算语义", () =>
    withMounted(async ({ render, host }) => {
        const show = (context: ContextPreview) => render(
            <ContextManifest context={context} onOpenMessage={vi.fn()} onOpenDocument={vi.fn()} />,
        );
        await show(preview);
        expect(host.textContent).toContain("预计 1 次调用");
        await show({ ...preview, reading: "analyze", batchInputTokens: 200, expectedCalls: 5 });
        expect(host.textContent).toContain("最多 5 次调用");
        expect(host.textContent).toContain("综合");
        expect(host.textContent).not.toContain("预计 5 次");
        await show({ ...preview, mode: "strict", expectedCalls: 0, estimatedTokens: 0 });
        expect(host.textContent).toContain("仅本地核对，不调用模型");
        expect(host.textContent).not.toContain("将发送给");
        expect(host.textContent).not.toContain("直接发送");
    }));


test.each(["message", "conversation"] as const)("仅引用 %s 时可从高级上下文查看发送范围", (type) =>
    withMounted(async (ctx) => {
        await ctx.render(
            <EscapeLayerProvider>
                <ContextInspector conversation={null} messages={[]} hideWhenEmpty
                    request={{ message: "", context: { references: [{ type, id: "old" }] } }} epoch={0}
                    onPreview={vi.fn()} onChange={vi.fn()} onRefresh={vi.fn()}
                    onOpenMessage={vi.fn()} onOpenDocument={vi.fn()} onCarry={vi.fn()} />
            </EscapeLayerProvider>,
        );
        const trigger = ctx.mustQuery('button[aria-label="高级上下文，发送范围，已添加资料 1"]');
        expect(trigger.textContent).toContain("高级上下文");
    }));

test("主动选择结合联网即开启搜索并保留已选版本", () =>
    withMockFetch(async () => okEnvelopeResponse(preview), () => withMounted(async (ctx) => {
        const enable = vi.fn();
        const change = vi.fn();
        const sources = [{ sourceId: "s", versionId: "v1", revision: 2 }];
        await ctx.render(
            <EscapeLayerProvider>
                <ContextInspector
                    conversation={null}
                    messages={[]}
                    request={{ message: "问题", context: { mode: "strict", sources } }}
                    epoch={0}
                    onPreview={vi.fn()}
                    onChange={change}
                    onRefresh={vi.fn()}
                    onOpenMessage={vi.fn()}
                    onOpenDocument={vi.fn()}
                    onCarry={vi.fn()}
                    onEnableWebSearch={enable}
                />
            </EscapeLayerProvider>,
        );
        const trigger = ctx.mustQuery('[data-ask-action="context"]');
        expect(trigger.textContent).toContain("严格引文");
        expect(trigger.getAttribute("aria-label")).toBe("严格引文，发送范围，已添加资料 1");
        await ctx.actFlush(() => trigger.click());
        expect(ctx.query('[aria-label="搜索历史"]')).toBeNull();
        const choose = async () => {
            await ctx.actFlush(() => ctx.mustQuery('[aria-label="回答范围"]').click());
            const combined = [...ctx.document.querySelectorAll<HTMLElement>('[role="option"]')]
                .find((item) => item.textContent?.includes("资料结合联网"));
            await ctx.actFlush(() => combined!.click());
        };
        expect(enable).not.toHaveBeenCalled();
        await choose();
        expect(ctx.query('[role="alertdialog"]')).toBeNull();
        expect(enable).toHaveBeenCalledTimes(1);
        expect(change).toHaveBeenCalledWith({ mode: "combined", sources });
    })),
);
