import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import { makeAiMessage } from "./test-helpers.ts";

test("并排查看不外发，切分支只在本地选定回答", async () => {
    let excluded = false;
    let snapshots = 0;
    const writes: unknown[] = [];
    const opened: string[] = [];
    await withMockFetch(
        async (_url, init) => {
            if ((init?.method ?? "GET") !== "GET") writes.push(init?.method);
            else snapshots++;
            return okEnvelopeResponse({
                question: { id: "q", text: "问题", digest: "d" },
                branchRevision: 7,
                revision: 2,
                tasks: [{
                    taskId: "partial", status: "partial", attempts: [{
                        attemptId: "one", providerId: "prov-private-id", modelId: "M2", status: "settled", inputTokens: 7,
                    }],
                    progress: { mode: "parallel", children: [
                        { providerId: "prov-private-id", providerName: "服务甲", modelId: "M2", messageId: "b" },
                        { providerName: "服务乙", modelId: "M3", error: "连接中断" },
                    ] },
                }],
                answers: [
                    ...(excluded ? [] : [{ id: "a", text: "第一条", modelId: "M1" }]),
                    { id: "b", text: "第二条", modelId: "M2" },
                ],
            });
        },
        () =>
            withMounted(async (ctx) => {
                // DOM-sensitive UI primitives must initialize after withMounted installs the browser globals.
                const { ComparisonPanel } =
                    await import("./ComparisonPanel.tsx");
                const render = (loaded = false) => ctx.render(
                    <EscapeLayerProvider>
                        <ComparisonPanel open onClose={vi.fn()}
                            models={[]}
                            sources={loaded ? [extra] : []}
                            messages={[
                                makeAiMessage({ id: "q", role: "user", content: "原始问题", projection: "安全问题" }),
                                makeAiMessage({ id: "a", role: "assistant", parentMessageId: "q", excluded }),
                            ]}
                            conversation={{
                                id: "c-1",
                                revision: excluded ? 3 : 2,
                                userId: "u",
                                historyEnabled: true,
                                title: "比较",
                                createdAt: 1,
                                updatedAt: 1,
                            }}
                            onContinue={(id) => opened.push(id)}
                        />
                    </EscapeLayerProvider>,
                );
                await render();
                expect(ctx.document.body.textContent).toContain("安全问题");
                expect(ctx.document.body.textContent).not.toContain("原始问题");
                expect(ctx.document.body.textContent).toContain("第一条");
                expect(ctx.document.body.textContent).toContain("服务乙 / M3 · 连接中断");
                expect(ctx.document.body.textContent).toContain("服务甲 / M2 · 输入 7");
                expect(ctx.document.body.textContent).not.toContain("prov-private-id");
                expect(ctx.document.querySelector('[data-comparison-mode="parallel"]')).toBeNull();
                expect(ctx.mustQuery(".comparison-history").hasAttribute("open")).toBe(false);
                expect(ctx.mustQuery(".comparison-notices").textContent).toContain("部分完成");
                await render(true);
                expect(snapshots).toBe(1);
                excluded = true;
                await render();
                expect(ctx.document.body.textContent).not.toContain("第一条");
                expect(ctx.document.body.textContent).toContain("第二条");
                excluded = false;
                await render();

                expect(ctx.document.body.textContent).toContain("第一条");
                expect(ctx.document.body.textContent).toContain("第二条");
                expect(writes).toEqual([]);
                await ctx.actFlush(() =>
                    ctx.mustQuery('[data-comparison-answer="b"] [data-ask-action="compare-continue"]').click(),
                );
                expect(writes).toEqual([]);
                expect(opened).toEqual(["b"]);
            }),
    );
});

test("解除资料关联立即丢弃已打开的比较正文，等待授权读取期间不能沿旧回答继续", async () => {
    const fresh = Promise.withResolvers<Response>();
    let reads = 0;
    const view = {
        question: { id: "q", text: "问题", digest: "d" }, revision: 2, branchRevision: 1, tasks: [],
        answers: [{ id: "a", text: "公开回答", modelId: "m" }, { id: "b", text: "关联资料内容", modelId: "n" }],
    };
    await withMockFetch(async () => ++reads === 1 ? okEnvelopeResponse(view) : fresh.promise,
        () => withMounted(async ctx => {
            const { ComparisonPanel } = await import("./ComparisonPanel.tsx");
            const render = (epoch: number, loaded = false) => ctx.render(<EscapeLayerProvider>
                <ComparisonPanel open onClose={vi.fn()} onContinue={vi.fn()} authorizationEpoch={epoch}
                    conversation={{ id: "c", userId: "u", title: "问题", historyEnabled: true, revision: 2, createdAt: 1, updatedAt: 1 }}
                    messages={[makeAiMessage({ id: "q", role: "user", content: "问题" })]}
                    models={[]} sources={loaded ? [extra] : []} />
            </EscapeLayerProvider>);
            await render(0);
            await render(0, true);
            expect(reads).toBe(1);
            expect(ctx.document.body.textContent).toContain("关联资料内容");
            await render(1);
            expect(ctx.document.body.textContent).not.toContain("关联资料内容");
            expect(ctx.query('[data-ask-action="compare-continue"]')).toBeNull();
            await ctx.actFlush(() => fresh.resolve(okEnvelopeResponse({ ...view, answers: view.answers.slice(0, 1) })));
            expect(ctx.document.body.textContent).toContain("公开回答");
            expect(ctx.document.body.textContent).not.toContain("关联资料内容");
            expect(reads).toBe(2);
        }));
});

test("关联会话变动、普通文档换版和锁定立即隐藏正文，无关更新核验后保留阅读位置", async () => {
    const pending = Array.from({ length: 6 }, () => Promise.withResolvers<Response>());
    const view = {
        question: { id: "q", text: "问题", digest: "d" }, revision: 2, branchRevision: 1, tasks: [],
        answers: [
            { id: "a", text: "公开回答", modelId: "m" },
            { id: "b", text: "关联会话内容", modelId: "n" },
            { id: "c", text: "关联文档内容", modelId: "p" },
        ],
    };
    let reads = 0;
    await withMockFetch(async () => reads++ === 0 ? okEnvelopeResponse(view) : pending[reads - 2]!.promise,
        () => withMounted(async ctx => {
            const { ComparisonPanel } = await import("./ComparisonPanel.tsx");
            const artifacts = await import("./save-to-note.ts");
            const { createDocumentEventSubscriptions } = await import("../documents/document-event-subscriptions.ts");
            const stream = Object.assign(ctx.document.createDocumentFragment(), { close: vi.fn() });
            const documentEvents = createDocumentEventSubscriptions(() => stream);
            const auth = vi.spyOn(artifacts, "useArtifactSession").mockReturnValue({
                generation: 1, userId: "u", draftEpoch: null, aiHandoff: null,
                isCurrent: () => true, isPreferenceSessionCurrent: () => true, documentEvents,
            });
            const render = (epoch: number) => ctx.render(<EscapeLayerProvider>
                <ComparisonPanel open onClose={vi.fn()} onContinue={vi.fn()} authorizationEpoch={epoch}
                    conversation={{ id: "c", userId: "u", title: "问题", historyEnabled: true, revision: 2, createdAt: 1, updatedAt: 1 }}
                    messages={[makeAiMessage({ id: "q", role: "user", content: "问题" })]}
                    models={[]} sources={[]} />
            </EscapeLayerProvider>);
            try {
                await render(1);
                expect(ctx.document.body.textContent).toContain("关联会话内容");
                await render(2);
                expect(ctx.document.body.textContent).not.toMatch(/关联会话内容|关联文档内容/);
                const linked = { ...view, answers: view.answers.filter(a => a.id !== "b") };
                const publicOnly = { ...view, answers: view.answers.slice(0, 1) };
                const update = (documentId: string) => ctx.actFlush(() => {
                    stream.dispatchEvent(Object.assign(new Event("document.updated"), {
                        data: JSON.stringify({ documentId, version: 2, updatedAt: 1 }),
                    }));
                });
                await ctx.actFlush(() => pending[0]!.resolve(okEnvelopeResponse(linked)));
                const body = '[data-comparison-answer="c"] [data-comparison-body]';
                ctx.mustQuery(body).scrollTop = 235;
                await update("other");
                await ctx.actFlush(() => pending[1]!.resolve(okEnvelopeResponse(linked)));
                expect(ctx.mustQuery(body).scrollTop).toBe(235);
                expect(ctx.mustQuery(body).textContent).toContain("关联文档内容");

                await ctx.actFlush(() => ctx.mustQuery(".comparison-actions button").click());
                expect(ctx.document.body.textContent).toContain("关联文档内容");
                await update("doc");
                expect(ctx.document.body.textContent).not.toContain("关联文档内容");
                expect(ctx.query('[data-ask-action="compare-continue"]')).toBeNull();
                await ctx.actFlush(() => pending[3]!.resolve(okEnvelopeResponse(publicOnly)));
                await ctx.actFlush(() => pending[2]!.resolve(okEnvelopeResponse(linked)));
                expect(ctx.document.body.textContent).toContain("公开回答");
                expect(ctx.document.body.textContent).not.toContain("关联文档内容");

                await ctx.actFlush(() => {
                    stream.dispatchEvent(Object.assign(new Event("document.lock.updated"), {
                        data: JSON.stringify({ type: "relocked", updatedAt: 2 }),
                    }));
                });
                expect(ctx.document.body.textContent).not.toContain("公开回答");
                await ctx.actFlush(() => documentEvents.publishRestriction({ id: "doc", version: 3, updatedAt: 3 }));
                expect(ctx.query('[data-ask-action="compare-continue"]')).toBeNull();
                await ctx.actFlush(() => pending[5]!.resolve(okEnvelopeResponse(publicOnly)));
                await ctx.actFlush(() => pending[4]!.resolve(okEnvelopeResponse(view)));
                expect(ctx.document.body.textContent).toContain("公开回答");
                expect(ctx.document.body.textContent).not.toMatch(/关联会话内容|关联文档内容/);
                expect(reads).toBe(7);
            } finally {
                auth.mockRestore();
                documentEvents.dispose();
            }
        }));
});

const extra = {
    sourceId: "other", versionId: "other-version", revision: 1, available: true, current: true,
    title: "无关资料", spaceId: "s", version: 1, kind: "text", documentId: null,
    documentVersion: null, generated: null, size: 1, characters: 1,
    chunks: 1, gaps: [] as string[], assetId: null, createdAt: 1,
} as const;

test.each([
    ["synthesis", "综合回答", 200],
    ["synthesis", "综合回答", 403],
    ["synthesis", "综合回答", 404],
    ["review", "交叉审阅", 200],
    ["parallel", "并行回答", 200],
] as const)("%s：主按钮确认当前发送范围，重试防重 (%s %i)", async (mode, label, status) => {
    const writes: { requestKey: string }[] = [];
    const rejection = Promise.withResolvers<Response>();
    const submitted: string[] = [];
    const reload = Promise.withResolvers<Response>();
    let rejected = false;
    let hidden = false;
    await withMockFetch(
        async (_url, init) => {
            if (init?.method === "POST") {
                writes.push(JSON.parse(init.body as string));
                if (status === 200) return okEnvelopeResponse({ taskId: "t", status: "queued", attempts: [] });
                if (writes.length === 1) throw new Error("响应丢失");
                if (writes.length === 2) return rejection.promise;
                return okEnvelopeResponse({ taskId: "second", status: "queued", attempts: [] });
            }
            if (rejected) return reload.promise;
            return okEnvelopeResponse({
                question: { id: "q", text: "问题", digest: "d" },
                branchRevision: 7,
                revision: 2,
                tasks: [],
                answers: [
                    { id: "a", digest: "da", text: "第一条", modelId: "M1" },
                    ...(hidden ? [] : [{ id: "b", digest: "db", text: "第二条", modelId: "M2" }]),
                ],
            });
        },
        () =>
            withMounted(async (ctx) => {
                // UI primitives require the mounted DOM during module initialization.
                const { ComparisonPanel } =
                    await import("./ComparisonPanel.tsx");
                const render = (added: boolean, revision = 1, authorizationEpoch = 0) => ctx.render(
                    <EscapeLayerProvider>
                        <ComparisonPanel open onClose={vi.fn()}
                            authorizationEpoch={authorizationEpoch}
                            models={(mode === "parallel" ? ["m", "n"] : ["m"]).map((id) => ({
                                    id,
                                    providerId: "p",
                                    providerName: "接收方",
                                    modelId: id === "m" ? "M3" : "M4",
                                    displayName: "综合模型",
                                    enabled: true,
                                    isDefault: false,
                                    visibleToUsers: true,
                                    supportsText: true,
                                    supportsStreaming: true,
                                    supportsTools: false,
                                    supportsVision: false,
                                    supportsReasoning: false,
                                    reasoningEfforts: [],
                                    defaultReasoningEffort: null,
                                    reasoningCapabilitySource: "unknown",
                                    configurationId: "config",
                                    updatedAt: 1,
                            }))}
                            sources={added ? [{ ...extra, revision }] : []}
                            messages={[
                                makeAiMessage({ id: "q", role: "user" }),
                            ]}
                            conversation={{
                                id: "c-1",
                                userId: "u",
                                historyEnabled: true,
                                title: "比较",
                                createdAt: 1,
                                updatedAt: 1,
                            }}
                            onContinue={(row) => {
                                throw Error(row);
                            }}
                            onSubmitted={(task) => submitted.push(task.taskId)}
                        />
                    </EscapeLayerProvider>,
                );
                await render(false);
                const click = (element: HTMLElement) =>
                    ctx.actFlush(() => element.click());
                const button = (text: string) =>
                    Array.from(ctx.document.querySelectorAll("button")).find(
                        (b) => b.textContent?.includes(text),
                    )!;
                const setup = async () => {
                    await click(ctx.mustQuery('[data-ask-action="compare-setup"]'));
                    await click(button(label));
                };
                await setup();
                const answer = (n: number) =>
                    ctx.mustQuery('[aria-label="转发回答 ' + n + '"]');
                const send = () => ctx.mustQuery<HTMLButtonElement>('[data-ask-action="comparison-send"]');
                expect(send().disabled).toBe(true);
                expect(ctx.document.querySelector('section [role="checkbox"]')).toBeNull();
                if (mode === "parallel") {
                    expect(ctx.document.body.textContent).not.toMatch(/费用|计费|可能跨服务商/);
                    await click(ctx.mustQuery('[data-comparison-target="m"] [role="checkbox"]'));
                    expect(send().disabled).toBe(true);
                    await click(ctx.mustQuery('[data-comparison-target="n"] [role="checkbox"]'));
                    await click(send());
                    expect(writes).toMatchObject([{ payload: { mode, allowForwarding: false, answers: [] } }]);
                    return;
                }
                expect(send().dataset.agentConfirm).toContain("转发");
                expect(send().textContent).toBe("转发并开始" + label);
                await click(answer(1));
                await click(ctx.mustQuery('fieldset [role="checkbox"]'));
                expect(ctx.document.body.textContent).toContain("可能跨服务商");
                expect(ctx.document.body.textContent).toContain("预计调用 1 次");
                expect(ctx.document.body.textContent).toContain("接收方 / M3 接收：本次问题、回答 1");
                await click(answer(2));
                await click(answer(1));
                expect(send().disabled).toBe(false);
                expect(writes).toEqual([]);
                if (mode === "review") {
                    await render(false, 1, 1);
                    expect(answer(2).getAttribute("aria-checked")).toBe("true");
                    expect(send().disabled).toBe(false);
                    hidden = true;
                    await render(false, 1, 2);
                    expect(send().disabled).toBe(true);
                    expect(ctx.query('[data-comparison-forward="b"]')).toBeNull();
                    expect(ctx.mustQuery('[role="alert"]').textContent).toContain("重新核对");
                    await click(answer(1));
                    await click(ctx.mustQuery('[data-comparison-target="m"] [role="checkbox"]'));
                    expect(send().disabled).toBe(false);
                    hidden = false;
                    await click(button("刷新"));
                    await click(answer(1));
                    await click(answer(2));
                    await render(true);
                    await click(ctx.mustQuery('[data-comparison-source="other"] [role="checkbox"]'));
                    expect(ctx.mustQuery("[data-comparison-scope]").textContent).toContain("无关资料");
                    await render(true, 2);
                    expect(send().disabled).toBe(true);
                    expect(answer(2).getAttribute("aria-checked")).toBe("false");
                    expect(ctx.mustQuery("[data-comparison-scope]").textContent).not.toContain("无关资料");
                    await click(ctx.mustQuery('[data-comparison-target="m"] [role="checkbox"]'));
                    await click(answer(2));
                    expect(ctx.mustQuery("[data-comparison-scope]").textContent).not.toContain("回答 1");
                }
                await click(send());
                expect(writes).toEqual([
                    expect.objectContaining({
                        kind: "comparison",
                        requestKey: expect.any(String),
                        payload: expect.objectContaining({
                            mode,
                            allowForwarding: true,
                            answers: [{ id: "b", digest: "db" }],
                            sources: [],
                            targets: [
                                { modelPk: "m", configurationId: "config" },
                            ],
                        }),
                    }),
                ]);
                if (status === 200) {
                    expect(submitted).toEqual(["t"]);
                    expect(ctx.document.querySelector('[aria-label="转发回答 2"]')).toBeNull();
                    return;
                }
                await render(true);
                expect(answer(2).getAttribute("aria-checked")).toBe("true");
                await click(send());
                expect(writes[0].requestKey).toBeTruthy();
                expect(writes[1]).toEqual(writes[0]);
                if (status === 403) await render(false);
                expect(ctx.document.body.textContent).toContain("第二条");
                rejected = true;
                const reason = status === 404 ? "接收模型已停用" : "比较权限已撤销";
                rejection.resolve(Response.json({ status: false, message: reason }, { status }));
                await ctx.actFlush(async () => { await rejection.promise; });
                expect(ctx.document.body.textContent).not.toContain("第二条");
                reload.resolve(okEnvelopeResponse({
                    question: { id: "q", text: "问题", digest: "d" }, branchRevision: 7, revision: 2,
                    tasks: [], answers: [{ id: "a", digest: "da", text: "第一条", modelId: "M1" }],
                }));
                await ctx.actFlush(async () => { await reload.promise; });
                expect(ctx.document.body.textContent).toContain("第一条");
                expect(ctx.document.body.textContent).not.toContain("第二条");
                expect(ctx.mustQuery('[role="alert"]').textContent).toContain(reason);
                await setup();
                expect(answer(1).getAttribute("aria-checked")).toBe("false");
                await click(answer(1));
                await click(ctx.mustQuery('fieldset [role="checkbox"]'));
                rejected = false;
                await click(send());
                expect(writes[2].requestKey).not.toBe(writes[0].requestKey);
                expect(ctx.document.body.textContent).not.toContain(reason);
            }),
    );
});

test.each([false, true])("消息迟到后选择活动问题，资料刷新不重选分支、排除原问题时更新问题（排除：%s）", async (removed) => {
    const opened: string[] = [];
    await withMockFetch(async (url, init) => {
        expect(init?.method ?? "GET").toBe("GET");
        const id = requestPath(url).split("/").at(-1);
        return okEnvelopeResponse({
            question: { id, text: id, digest: "d" }, branchRevision: 1, revision: 1,
            tasks: [], answers: [{ id: "a", text: "回答-" + id, modelId: "m" }],
        });
    }, () => withMounted(async (ctx) => {
        const { ComparisonPanel } = await import("./ComparisonPanel.tsx");
        const render = (loaded: boolean, refreshed = false) => ctx.render(
            <EscapeLayerProvider>
                <ComparisonPanel open onClose={vi.fn()} models={[]} sources={refreshed ? [extra] : []}
                    messages={loaded ? [makeAiMessage({ id: "first", role: "user", excluded: refreshed && removed }),
                        makeAiMessage({ id: "second", role: "user" })] : []}
                    conversation={{ id: "c", userId: "u", historyEnabled: true, title: "比较",
                        activeLeafMessageId: "first", createdAt: 1, updatedAt: 1 }}
                    onContinue={(id) => opened.push(id)} />
            </EscapeLayerProvider>,
        );
        await render(false);
        await render(true);
        expect(ctx.document.body.textContent).toContain("回答-first");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="compare-continue"]').click());
        await render(true, true);
        expect(opened).toEqual(["a"]);
        if (!removed) {
            expect(ctx.document.body.textContent).toContain("回答-first");
            return;
        }
        expect(ctx.document.body.textContent).toContain("回答-second");
        expect(ctx.document.body.textContent).not.toContain("回答-first");
    }));
});


test("最新两份回答可换栏，重新阅读保留滚动，继续才回到聊天输入", async () => {
    const opened: string[] = [];
    const paths: string[] = [];
    await withMockFetch(async (url, init) => {
        paths.push((init?.method ?? "GET") + " " + requestPath(url));
        return okEnvelopeResponse({
            question: { id: "q", text: "问题", digest: "d" }, revision: 1, branchRevision: 1, tasks: [],
            answers: ["a", "b", "c", "d"].map((id) => ({ id, text: "# 标题 " + id, modelId: id })),
        });
    }, () => withMounted(async (ctx) => {
        const { ComparisonPanel } = await import("./ComparisonPanel.tsx");
        const { createRef } = await import("react");
        const input = createRef<HTMLTextAreaElement>();
        const render = (open: boolean, authorizationEpoch = 0) => ctx.render(
            <EscapeLayerProvider>
                <textarea ref={input} defaultValue="保留草稿" />
                <ComparisonPanel open={open} onClose={vi.fn()} onContinue={(id) => opened.push(id)}
                    authorizationEpoch={authorizationEpoch} readingLeaf="d" returnFocus={input} models={[]} sources={[]}
                    conversation={{ id: "c", userId: "u", historyEnabled: true, title: "比较",
                        activeLeafMessageId: "other", createdAt: 1, updatedAt: 1 }}
                    messages={[makeAiMessage({ id: "q", role: "user" }),
                        makeAiMessage({ id: "d", role: "assistant", parentMessageId: "q" }),
                        makeAiMessage({ id: "other", role: "user" })]} />
            </EscapeLayerProvider>,
        );
        const { createAgent } = await import("@ui-sdk/react/agent");
        const agent = createAgent();
        await render(true);
        const labels = agent.snapshot()
            .filter((entry) => !entry.offPage && entry.component !== "closed" && entry.component !== "more")
            .map((entry) => entry.label);
        expect(labels.every(Boolean)).toBe(true);
        expect(labels).toContain("选择问题");
        expect(labels).toContain("发起比较");
        const card = (id: string) => ctx.mustQuery('[data-comparison-answer="' + id + '"]');
        const click = (selector: string) => ctx.actFlush(() => ctx.mustQuery(selector).click());
        const pick = async (slot: number, id: string) => {
            await click('[data-ask-compare-slot="' + slot + '"]');
            await click('[data-ask-compare-select="' + id + '"]');
        };
        expect(card("d").textContent).toContain("已选继续");
        expect(ctx.mustQuery("h1", card("c")).textContent).toBe("标题 c");
        ctx.mustQuery("[data-comparison-body]", card("c")).scrollTop = 345;
        await pick(0, "a");
        await pick(1, "b");
        expect(card("a").textContent).not.toContain("已选继续");
        expect(card("b").textContent).not.toContain("已选继续");
        await pick(1, "c");
        await render(true, 1);
        expect(card("a").textContent).toContain("标题 a");
        expect(ctx.mustQuery("[data-comparison-body]", card("c")).scrollTop).toBe(345);
        expect(opened).toEqual([]);
        await click('[data-comparison-answer="a"] [data-ask-action="compare-continue"]');
        await render(false);
        expect(opened).toEqual(["a"]);
        expect(paths).toEqual(["GET /api/ai/comparisons/c/q", "GET /api/ai/comparisons/c/q"]);
        expect(ctx.document.activeElement).toBe(input.current);
        expect(input.current?.value).toBe("保留草稿");
    }));
});

test("历史尝试有未知回执时，普通失败不掩盖风险", async () => {
    await withMockFetch(async () => okEnvelopeResponse({
        question: { id: "q", text: "问题", digest: "d" }, revision: 1, branchRevision: 1,
        tasks: [
            { taskId: "later", status: "failed", reason: "连接失败", attempts: [] },
            { taskId: "prior", status: "partial", attempts: [{ attemptId: "u", status: "unknown", receiptConflict: true }] },
        ],
        answers: [{ id: "a", text: "仍可阅读", modelId: "m" }],
    }), () => withMounted(async (ctx) => {
        const { ComparisonPanel } = await import("./ComparisonPanel.tsx");
        await ctx.render(
            <EscapeLayerProvider>
                <ComparisonPanel open onClose={vi.fn()} onContinue={vi.fn()} models={[]} sources={[]}
                    conversation={{ id: "c", userId: "u", historyEnabled: true, title: "比较", createdAt: 1, updatedAt: 1 }}
                    messages={[makeAiMessage({ id: "q", role: "user" })]} />
            </EscapeLayerProvider>,
        );
        expect(ctx.mustQuery("[role=alert]").textContent).toMatch(/回执冲突.*结果未知.*请勿重复提交/);
        expect(ctx.mustQuery<HTMLButtonElement>('[data-ask-action="compare-setup"]').disabled).toBe(true);
        expect(ctx.mustQuery("[data-comparison-body]").textContent).toContain("仍可阅读");
    }));
});
