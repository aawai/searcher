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
                expect(ctx.mustQuery('[data-ask-action="context"]').textContent).toBe("发送范围");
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
                expect(ctx.document.body.textContent).not.toContain("当前配置不允许联网搜索");
                await ctx.actFlush(() => ctx.mustQuery('[aria-label="回答范围"]').click());
                const combined = [...ctx.document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent?.includes("资料结合联网"));
                await ctx.actFlush(() => combined!.click());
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
        const details = [...ctx.document.querySelectorAll("details")].find((d) => d.querySelector("summary")?.textContent?.startsWith("阶段摘要"))!;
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
        await ctx.actFlush(() => [...ctx.document.querySelectorAll("button")].find((b) => b.textContent === "重新核对")!.click());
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


test.each(["message", "conversation"] as const)("仅引用 %s 时可从输入区直接核对发送范围", (type) =>
    withMounted(async (ctx) => {
        await ctx.render(
            <EscapeLayerProvider>
                <ContextInspector conversation={null} messages={[]} hideWhenEmpty
                    request={{ message: "", context: { references: [{ type, id: "old" }] } }} epoch={0}
                    onPreview={vi.fn()} onChange={vi.fn()} onRefresh={vi.fn()}
                    onOpenMessage={vi.fn()} onOpenDocument={vi.fn()} onCarry={vi.fn()} />
            </EscapeLayerProvider>,
        );
        const trigger = ctx.mustQuery('[data-ask-action="context"]');
        expect(trigger.textContent).toContain(type === "message" ? "消息" : "对话");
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
        expect(trigger.getAttribute("aria-label")).toContain("发送范围，已选择，严格引文");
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

const common = {
    conversation: null, messages: [], epoch: 0,
    onOpenMessage: vi.fn(), onOpenDocument: vi.fn(), onCarry: vi.fn(),
    onRefresh: vi.fn(), onChange: vi.fn(), onPreview: vi.fn(),
};

test("目标分支只预演真实修订，关面板保留完整清单，关闭期间更改请求才失效", async () => {
    const publish = vi.fn();
    const request = {
        message: "沿分支提问", parentMessageId: "other", conversationId: conversation.id,
        expectedActiveLeafMessageId: "a", expectedRevision: 3, expectedBranchRevision: 5,
        attachments: [{ id: "f", type: "text" as const, mimeType: "text/plain", name: "附件", data: "一" }],
    };
    const calls: unknown[] = [];
    await withMockFetch(async (url, init) => {
        if (requestPath(url).endsWith("/context")) return okEnvelopeResponse({
            revision: 3, references: [], summary: { valid: true, text: "旧摘要" },
        });
        calls.push(await new Response(init?.body).json());
        return okEnvelopeResponse({ ...preview, summary: false });
    }, () => withMounted(async (ctx) => {
        const render = (open: boolean, data = "一", epoch = 0, spaceRevision?: number, revision = 3, detached = false, id = "f") => ctx.render(
            <EscapeLayerProvider>
                <ContextInspector {...common} conversation={{ ...conversation, revision }} onPreview={publish} open={open} epoch={epoch} detached={detached}
                    request={{ ...request, expectedRevision: revision, context: { expectedSpaceRevision: spaceRevision },
                        attachments: [{ ...request.attachments[0], id, data }] }} />
            </EscapeLayerProvider>,
        );
        await render(true, "一", 0, 5);
        await ctx.actFlush(() => {}, 210);
        const overview = ctx.mustQuery('[data-ask-preview="ready"]');
        expect(overview.textContent).toContain("清空原阶段摘要");
        expect(overview.textContent).not.toContain("旧摘要");
        expect(overview.textContent).toContain("同名");
        expect(overview.textContent).toContain("附件");
        const planned = { ...request, context: { expectedSpaceRevision: 5 } };
        expect(calls).toEqual([planned]);
        await render(false, "一", 0, 5);
        await render(false, "", 0, 5, 3, true);
        await render(false, "一", 1);
        await render(false, "一", 1, 5);
        await render(false, "一", 2, 5, 4, false, "restored");
        expect(publish.mock.calls).toEqual([[{ ...preview, summary: false }]]);
        await render(false, "二", 2, 5, 4, false, "restored");
        expect(publish).toHaveBeenLastCalledWith(null);
        expect(calls).toEqual([planned]);
    }));
});

test("附件恢复中打开面板不核对半份草稿，恢复后只发布最终问题、附件和范围", async () => {
    const publish = vi.fn();
    const calls: unknown[] = [];
    const file = { id: "1", type: "text" as const, mimeType: "text/plain", name: "一.txt", data: "一" };
    const final = {
        message: "修改后的问题", context: { background: "补充说明" },
        attachments: [file, { ...file, id: "2", name: "二.txt", data: "二" }],
    };
    await withMockFetch(async (_, init) => {
        calls.push(await new Response(init?.body).json());
        return okEnvelopeResponse(preview);
    }, () => withMounted(async (ctx) => {
        const render = (detached: boolean) => ctx.render(<EscapeLayerProvider>
            <ContextInspector {...common} open detached={detached} onPreview={publish}
                request={detached ? { message: "原问题", attachments: [file] } : final} />
        </EscapeLayerProvider>);
        await render(true);
        await ctx.actFlush(() => {}, 210);
        expect(ctx.mustQuery('[data-ask-action="context-recheck"]').hasAttribute("disabled")).toBe(true);
        expect(calls).toEqual([]);
        expect(publish).not.toHaveBeenCalled();
        await render(false);
        await ctx.actFlush(() => {}, 210);
        expect(calls).toEqual([final]);
        expect(publish).toHaveBeenCalledExactlyOnceWith(preview);
    }));
});


test.each([403, 404, 409])("预演失败 %i 交回发送守卫，关窗不解除拦截", async (code) => {
    const guard = vi.fn();
    const publish = vi.fn();
    await withMockFetch(async () => Response.json({ status: false, message: "范围无法核实" }, { status: code }), () => withMounted(async (ctx) => {
        const show = (open: boolean) => ctx.render(<EscapeLayerProvider>
            <ContextInspector {...common} open={open} hideWhenEmpty request={{ message: "核对" }}
                onPreview={publish} onReviewRequired={guard} />
        </EscapeLayerProvider>);
        await show(true);
        await ctx.actFlush(() => {}, 210);
        expect(ctx.mustQuery('[data-ask-preview="error"]').textContent).toContain("范围无法核实");
        await show(false);
        expect(guard).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("范围无法核实"));
        expect(publish).toHaveBeenLastCalledWith(null);
    }));
});

test("服务端问题交给发送守卫，不标记已核对；重新核对成功后清除告警", async () => {
    const blocked = { ...preview, problems: ["空间禁止联网"] };
    const publish = vi.fn();
    let value = blocked;
    await withMockFetch(async () => okEnvelopeResponse(value), () => withMounted(async (ctx) => {
        await ctx.render(<EscapeLayerProvider>
            <ContextInspector {...common} open onPreview={publish} request={{ message: "核对" }} />
        </EscapeLayerProvider>);
        await ctx.actFlush(() => {}, 210);
        expect(ctx.mustQuery('[data-ask-preview="problem"] [role="alert"]').textContent).toContain("空间禁止联网");
        expect(ctx.query('[data-ask-preview="ready"]')).toBeNull();
        expect(publish).toHaveBeenLastCalledWith(blocked);
        value = preview;
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="context-recheck"]').click());
        expect(ctx.query('[data-ask-preview="ready"]')).toBeNull();
        await ctx.actFlush(() => {}, 210);
        expect(ctx.mustQuery('[data-ask-preview="ready"]').textContent).toContain("已核对");
        expect(ctx.query('[role="alert"]')).toBeNull();
        expect(publish).toHaveBeenLastCalledWith(preview);
    }));
});

test("固定背景只读获准的标题和版本，逐键输入不重复读取，撤权后不再回显", async () => {
    const calls: string[] = [];
    const pin = { type: "document" as const, id: "d", version: 3, policy: "snapshot" as const };
    let revoked = false;
    await withMockFetch(async (url) => {
        calls.push(requestPath(url));
        if (requestPath(url).endsWith("/context"))
            return okEnvelopeResponse({ revision: 3, references: [pin], summary: null });
        if (revoked) return new Response(null, { status: 404 });
        return okEnvelopeResponse([{ ...pin, title: "海岸调查" }]);
    }, () => withMounted(async (ctx) => {
        const render = (message: string, epoch = 0) => ctx.render(<EscapeLayerProvider>
            <ContextInspector {...common} hideWhenEmpty epoch={epoch}
                conversation={{ ...conversation, pinnedReferences: [{ type: "document", id: "d" }] }}
                request={{ message }} />
        </EscapeLayerProvider>);
        await render("调");
        await render("调查");
        expect(ctx.mustQuery('[data-ask-context-pin-title="d"]').textContent).toContain("海岸调查 v3");
        expect(calls).toEqual(["/api/ai/conversations/c-1/context", "/api/ai/context/references"]);
        revoked = true;
        await render("调查", 1);
        expect(ctx.host.textContent).not.toContain("海岸调查");
    }));
});

test("资料升级使用相同来源的获准版本，不误选同名资料", async () => {
    const change = vi.fn();
    const sources = [{ sourceId: "a", versionId: "old", revision: 1 }];
    await withMockFetch(async (url) => {
        expect(requestPath(url)).toBe("/api/ai/sources");
        return okEnvelopeResponse(["b", "a"].map((sourceId) => ({
            sourceId, versionId: sourceId + "-2", revision: 2, version: 2, title: "同名", current: true, available: true,
        })));
    }, () => withMounted(async (ctx) => {
        await ctx.render(<EscapeLayerProvider>
            <ContextInspector {...common} open onChange={change} referenceError="版本已变化"
                request={{ message: "", context: { mode: "strict", sources } }} />
        </EscapeLayerProvider>);
        expect(ctx.query('[data-ask-update-version="b"]')).toBeNull();
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-update-version="a"]').click());
        expect(change).toHaveBeenCalledWith({ mode: "strict", sources: [{ sourceId: "a", versionId: "a-2", revision: 2 }] });
    }));
});

test("输入区按版本展示同名资料并只移除首项，不重复文档、附件", () => withMounted(async (ctx) => {
    const change = vi.fn();
    const sources = [1, 2].map((version) => ({ sourceId: "s", versionId: "v" + version, revision: 2 }));
    const context = { sources, references: [{ type: "document" as const, id: "d" }], background: "私有背景" };
    await ctx.render(<EscapeLayerProvider>
        <ContextInspector {...common} hideWhenEmpty onChange={change} request={{ message: "", context }}
            entries={sources.map((s, i) => ({ type: "source", id: s.sourceId, versionId: s.versionId, title: "海岸调查", version: i + 1 }))} />
    </EscapeLayerProvider>);
    const summary = ctx.mustQuery("[data-ask-range-summary]");
    expect(summary.textContent).toContain("海岸调查 v1 等 2 项");
    expect(summary.textContent).toContain("补充背景");
    expect(summary.textContent).not.toContain("私有背景");
    expect(summary.textContent).not.toContain("文档");
    await ctx.actFlush(() => ctx.mustQuery('[data-ask-remove="s"]').click());
    expect(change).toHaveBeenCalledWith({ ...context, sources: [sources[1]] });
}));

test("失效文档重新读取最新版本后显式换版，不把原选段位置套到新版", async () => {
    const change = vi.fn();
    const refs = [{ type: "document" as const, id: "a", version: 1 }, { type: "document" as const, id: "b", version: 1, start: 2, end: 7 }];
    await withMockFetch(async (url, init) => {
        expect(requestPath(url)).toBe("/api/ai/context/references");
        expect(await new Response(init?.body).json()).toMatchObject({ context: { references: [{ type: "document", id: "a" }] } });
        return okEnvelopeResponse([{ type: "document", id: "a", title: "新版", version: 3 }]);
    }, () => withMounted(async (ctx) => {
        await ctx.render(<EscapeLayerProvider>
            <ContextInspector {...common} open onChange={change} referenceError="版本已变化"
                request={{ message: "", context: { references: refs } }} />
        </EscapeLayerProvider>);
        expect(ctx.query('[data-ask-update-version="b"]')).toBeNull();
        expect(change).not.toHaveBeenCalled();
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-update-version="a"]').click());
        expect(change).toHaveBeenCalledWith({ references: [{ ...refs[0], version: 3 }, refs[1]] });
    }));
});

