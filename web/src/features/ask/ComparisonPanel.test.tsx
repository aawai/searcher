import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import { makeAiMessage } from "./test-helpers.ts";

test("并排查看不外发，切分支仅提交选中回答与预期修订", async () => {
    let excluded = false;
    const writes: unknown[] = [];
    const opened: string[] = [];
    await withMockFetch(
        async (_url, init) => {
            if (init?.method === "PATCH") {
                writes.push(JSON.parse(init.body as string));
                return okEnvelopeResponse({ id: "c-1", activeLeafMessageId: "b", branchRevision: 8 });
            }
            if ((init?.method ?? "GET") !== "GET") writes.push(init?.method);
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
                const render = () => ctx.render(
                    <EscapeLayerProvider>
                        <ComparisonPanel open onClose={vi.fn()}
                            models={[]}
                            sources={[]}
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
                            onContinue={(row) => opened.push(row.id, row.activeLeafMessageId!, String(row.branchRevision))}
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
                    Array.from(ctx.document.querySelectorAll("button"))
                        .find((b) => b.textContent?.includes("沿回答 2 继续"))!
                        .click(),
                );
                expect(writes).toEqual([
                    { activeLeafMessageId: "b", expectedBranchRevision: 7 },
                ]);
                expect(opened).toEqual(["c-1", "b", "8"]);
            }),
    );
});

const extra = {
    sourceId: "other", versionId: "other-version", revision: 1, available: true, current: true,
    title: "无关资料", spaceId: "s", version: 1, kind: "text", documentId: null,
    documentVersion: null, generated: null, size: 1, characters: 1,
    chunks: 1, gaps: [] as string[], assetId: null, createdAt: 1,
} as const;

test.each([200, 403, 404])("跨服务商综合：选项变化清空确认，只转发再次授权的回答标识 (%i)", async (status) => {
    const writes: { requestKey: string }[] = [];
    const rejection = Promise.withResolvers<Response>();
    const reload = Promise.withResolvers<Response>();
    let rejected = false;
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
                    { id: "b", digest: "db", text: "第二条", modelId: "M2" },
                ],
            });
        },
        () =>
            withMounted(async (ctx) => {
                // UI primitives require the mounted DOM during module initialization.
                const { ComparisonPanel } =
                    await import("./ComparisonPanel.tsx");
                const render = (added: boolean) => ctx.render(
                    <EscapeLayerProvider>
                        <ComparisonPanel open onClose={vi.fn()}
                            models={[
                                {
                                    id: "m",
                                    providerId: "p",
                                    providerName: "接收方",
                                    modelId: "M3",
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
                                },
                            ]}
                            sources={added ? [extra] : []}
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
                                throw Error(row.id);
                            }}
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
                await click(ctx.mustQuery('[data-ask-action="comparison-advanced"]'));
                await click(button("综合回答"));
                const answer = (n: number) =>
                    ctx.mustQuery('[aria-label="转发回答 ' + n + '"]');
                const confirm = () =>
                    ctx.mustQuery('section [role="checkbox"]');
                await click(answer(1));
                await click(ctx.mustQuery('fieldset [role="checkbox"]'));
                expect(ctx.document.body.textContent).toContain("可能跨服务商");
                expect(ctx.document.body.textContent).toContain("预计调用 1 次");
                expect(ctx.document.body.textContent).toContain("接收方 / M3 接收：本次问题、回答 1");
                await click(confirm());
                await click(answer(2));
                await click(answer(1));
                expect(confirm().getAttribute("aria-checked")).toBe("false");
                expect(writes).toEqual([]);
                await click(confirm());
                await click(button("开始综合回答"));
                expect(writes).toEqual([
                    expect.objectContaining({
                        kind: "comparison",
                        requestKey: expect.any(String),
                        payload: expect.objectContaining({
                            mode: "synthesis",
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
                    expect(ctx.document.querySelector('[aria-label="转发回答 2"]')).toBeNull();
                    return;
                }
                await render(true);
                await click(ctx.mustQuery('[data-ask-action="comparison-advanced"]'));
                await click(button("综合回答"));
                await click(answer(2));
                await click(ctx.mustQuery('fieldset [role="checkbox"]'));
                await click(confirm());
                await click(button("开始综合回答"));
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
                await click(ctx.mustQuery('[data-ask-action="comparison-advanced"]'));
                await click(button("综合回答"));
                expect(answer(1).getAttribute("aria-checked")).toBe("false");
                await click(answer(1));
                await click(ctx.mustQuery('fieldset [role="checkbox"]'));
                await click(confirm());
                rejected = false;
                await click(button("开始综合回答"));
                expect(writes[2].requestKey).not.toBe(writes[0].requestKey);
                expect(ctx.document.body.textContent).not.toContain(reason);
            }),
    );
});

test.each([false, true])("消息迟到后选择活动问题，资料刷新不丢续写、排除原问题时忽略旧响应（排除：%s）", async (removed) => {
    const patch = Promise.withResolvers<Response>();
    const opened: string[] = [];
    await withMockFetch(async (url, init) => {
        if (init?.method === "PATCH") return patch.promise;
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
                    onContinue={(row) => opened.push(row.activeLeafMessageId!)} />
            </EscapeLayerProvider>,
        );
        await render(false);
        await render(true);
        expect(ctx.document.body.textContent).toContain("回答-first");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="comparison-continue"]').click());
        await render(true, true);
        patch.resolve(okEnvelopeResponse({ id: "c", activeLeafMessageId: "a", branchRevision: 2 }));
        await ctx.actFlush(async () => { await patch.promise; });
        if (!removed) {
            expect(opened).toEqual(["a"]);
            return;
        }
        expect(opened).toEqual([]);
        expect(ctx.document.body.textContent).toContain("回答-second");
        expect(ctx.document.body.textContent).not.toContain("回答-first");
    }));
});
