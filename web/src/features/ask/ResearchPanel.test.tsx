import { expect, test, vi } from "vitest";
import {
    flushMicrotasks,
    okEnvelopeResponse,
    requestPath,
    withMockFetch,
} from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
const models = [
    {
        id: "m",
        modelId: "m",
        displayName: "测试模型",
        providerId: "p",
        configurationId: "v",
        enabled: true,
        visibleToUsers: true,
        isDefault: false,
        supportsText: true,
        supportsVision: false,
        supportsTools: false,
        supportsStreaming: true,
        supportsReasoning: false,
        reasoningEfforts: [],
        defaultReasoningEffort: null,
        reasoningCapabilitySource: "unknown" as const,
        updatedAt: 1,
    },
];

function setInputValue(node: HTMLTextAreaElement | HTMLInputElement, value: string) {
    Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(node),
        "value",
    )!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
}

test("研究范围变更必须重新确认；全网无通道时禁止提交", async () => {
    const sent: string[] = [];
    await withMockFetch(
        async (input, init) => {
            const url = requestPath(input);
            if (init?.method === "POST") sent.push(url);
            return okEnvelopeResponse(
                url.endsWith("/channel") ? { search: null } : [],
            );
        },
        () =>
            withMounted(async (ctx) => {
                const { ResearchPanel } = await import("./ResearchPanel.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                await ctx.render(
                    <EscapeLayerProvider>
                        <ResearchPanel onClose={vi.fn()}
                            conversation={{
                                id: "c",
                                userId: "u",
                                title: "测试",
                                historyEnabled: true,
                                createdAt: 1,
                                updatedAt: 1,
                            }}
                            spaceId={null}
                            sources={[]}
                            models={models}
                            onOpen={() => {
                                throw new Error("未保存");
                            }}
                        />
                    </EscapeLayerProvider>,
                );
                const button = (text: string) =>
                    Array.from(
                        ctx.document.querySelectorAll<HTMLButtonElement>(
                            "button",
                        ),
                    ).find((b) => b.textContent?.includes(text))!;
                const click = (node: HTMLElement) =>
                    ctx.actFlush(async () => {
                        node.click();
                        await flushMicrotasks(6);
                    });
                const [plan, pages] = Array.from(
                    ctx.document.querySelectorAll<HTMLTextAreaElement>(
                        "textarea",
                    ),
                );
                const [web, approve] = Array.from(
                    ctx.document.querySelectorAll<HTMLElement>(
                        '[role="checkbox"]',
                    ),
                );
                await ctx.actFlush(async () => {
                    setInputValue(plan, "查证新报告");
                    setInputValue(pages, "https://example.com/report");
                });
                await click(approve);
                expect([
                    plan.value,
                    pages.value,
                    approve.getAttribute("aria-checked") === "true",
                ]).toEqual(["查证新报告", "https://example.com/report", true]);
                expect(button("开始研究").disabled).toBe(false);
                const calls = ctx.mustQuery<HTMLInputElement>('input[type="number"]');
                const limits = calls.closest("details")!;
                expect(limits.open).toBe(false);
                await click(limits.querySelector("summary")!);
                await ctx.actFlush(() => setInputValue(calls, "1"));
                expect(button("开始研究").disabled).toBe(true);
                expect(ctx.mustQuery('[role="status"]').textContent).toContain("部分证据");
                await click(approve);
                await ctx.actFlush(async () =>
                    setInputValue(pages, "https://other.example.com/report"),
                );
                expect(approve.getAttribute("aria-checked") === "true").toBe(
                    false,
                );
                expect(button("开始研究").disabled).toBe(true);
                await click(web);
                await click(approve);
                expect(button("开始研究").disabled).toBe(true);
                expect(sent).toEqual([]);
            }),
    );
});

test("切换研究记录不接受迟到的保存导航，移出空间重新读取授权记录", async () => {
    const save = Promise.withResolvers<Response>();
    const start = Promise.withResolvers<Response>();
    let authorized = true;
    let available = true;
    let running = false;
    let denied = false;
    const reload = Promise.withResolvers<Response>();
    const extra = {
        sourceId: "other", versionId: "other-version", revision: 1, available: true, current: true,
        title: "无关资料", spaceId: "s", version: 1, kind: "text", documentId: null,
        documentVersion: null, generated: null, size: 1, characters: 1,
        chunks: 1, gaps: [] as string[], assetId: null, createdAt: 1,
    } as const;
    let submitted = false;
    const opened: string[] = [];
    await withMockFetch(async (input) => {
        const url = requestPath(input);
        if (url.endsWith("/save")) return save.promise;
        if (url === "/api/ai/tasks") {
            submitted = true;
            return start.promise;
        }
        if (!url.includes("/research/")) return okEnvelopeResponse([]);
        if (url.includes("/history/")) return okEnvelopeResponse(authorized
            ? [{ taskId: "A", createdAt: 1 }, { taskId: "B", createdAt: 2 }] : []);
        if (url.endsWith("/channel")) return okEnvelopeResponse({ search: null });
        if (url.endsWith("/control")) {
            denied = true;
            return new Response(null, { status: 403 });
        }
        if (denied) return reload.promise;
        if (!available) return new Response(null, { status: 404 });
        return okEnvelopeResponse({
            paused: running,
            request: { plan: "研究", sources: [{ sourceId: "s1", versionId: "v1", revision: 1 }], pages: ["https://example.com/report"], spaceId: "s" },
            task: { status: running ? "running" : "succeeded", attempts: [], budget: { maxCalls: 2 } },
            evidence: [{ key: "1", title: "来源", text: "摘录-" + url.at(-1) }],
            gaps: [], finished: true,
        });
    }, () => withMounted(async (ctx) => {
        const { ResearchPanel } = await import("./ResearchPanel.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const render = (spaceId: string | null, added = false) => ctx.render(
            <EscapeLayerProvider>
                <ResearchPanel onClose={vi.fn()} conversation={{ id: "c", userId: "u", title: "研究", historyEnabled: true,
                    spaceId, createdAt: 1, updatedAt: 1 }} spaceId={spaceId} models={models} sources={[{
                        sourceId: "s1", versionId: "v1", revision: 1, available, current: true,
                        title: "资料", spaceId: "s", version: 1, kind: "text", documentId: null,
                        documentVersion: null, generated: null, size: 1, characters: 1,
                        chunks: 1, gaps: [], assetId: null, createdAt: 1,
                    }, ...(added ? [extra] : [])]}
                    onOpen={(_, mid) => opened.push(mid)} />
            </EscapeLayerProvider>,
        );
        await render("s");
        expect(ctx.document.body.textContent).toContain("摘录-A");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="research-save"]').click());
        await ctx.actFlush(() => {
            const select = ctx.mustQuery<HTMLSelectElement>("select");
            select.value = "B";
            select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        save.resolve(okEnvelopeResponse({ messageId: "report" }));
        await ctx.actFlush(async () => { await save.promise; });
        expect(opened).toEqual([]);
        expect(ctx.document.body.textContent).toContain("摘录-B");
        const change = (id: string) => ctx.actFlush(() => {
            const select = ctx.mustQuery<HTMLSelectElement>("select");
            select.value = id;
            select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await change("");
        await ctx.actFlush(() => {
            const [plan, pages] = ctx.document.querySelectorAll("textarea");
            setInputValue(plan, "核对报告");
            setInputValue(pages, "https://example.com/report");
        });
        await ctx.actFlush(() => ctx.document.querySelectorAll<HTMLElement>('[role="checkbox"]')[1].click());
        const button = Array.from(ctx.document.querySelectorAll("button")).find((b) => b.textContent?.includes("开始研究"))!;
        expect(button.disabled).toBe(false);
        await ctx.actFlush(() => button.click());
        expect(submitted).toBe(true);
        await change("B");
        start.resolve(okEnvelopeResponse({ taskId: "C" }));
        await ctx.actFlush(async () => { await start.promise; });
        expect(ctx.document.body.textContent).toContain("摘录-B");
        available = false;
        await render("s");
        expect(ctx.document.body.textContent).not.toContain("摘录-B");
        available = true;
        running = true;
        await render("s");
        const clickAction = (label: string) => ctx.actFlush(() =>
            Array.from(ctx.document.querySelectorAll("button")).find((b) => b.textContent === label)!.click(),
        );
        await clickAction("调整范围");
        await ctx.actFlush(() => setInputValue(ctx.mustQuery<HTMLTextAreaElement>("textarea"), "保留我的修改"));
        await ctx.actFlush(() => ctx.mustQuery('fieldset [role="checkbox"]').click());
        await render("s", true);
        expect(ctx.mustQuery<HTMLTextAreaElement>("textarea").value).toBe("保留我的修改");
        expect(ctx.mustQuery('fieldset [role="checkbox"]').getAttribute("aria-checked")).toBe("false");
        await clickAction("确认范围并继续");
        expect(ctx.document.body.textContent).not.toContain("摘录-B");
        expect(ctx.document.querySelector("textarea")).toBeNull();
        reload.resolve(new Response(null, { status: 403 }));
        await ctx.actFlush(async () => { await reload.promise; });
        denied = false;
        running = false;
        await change("A");
        await change("B");
        expect(ctx.document.body.textContent).toContain("摘录-B");
        authorized = false;
        await render(null);
        expect(ctx.document.body.textContent).not.toContain("摘录-B");
    }));
});

test("同一原件跨空间关联只选一处，研究面板显示所选关联的版本", async () => {
    const original = {
        sourceId: "a", spaceId: "alpha", versionId: "shared", version: 2, revision: 2,
        title: "原空间资料", current: true, available: true, kind: "text" as const, size: 5,
        documentId: null, documentVersion: null, generated: null, assetId: null, characters: 3,
        chunks: 1, gaps: [], createdAt: 1,
    };
    const copy = { ...original, sourceId: "b", spaceId: "beta", title: "复用资料", version: 1, revision: 1 };
    const sources = [original, copy];
    await withMockFetch(async (input) => {
        const url = requestPath(input);
        return okEnvelopeResponse(url.endsWith("/channel") ? { search: null } : url.endsWith("/sources") ? sources : []);
    }, () => withMounted(async (ctx) => {
        const { ResearchPanel } = await import("./ResearchPanel.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<EscapeLayerProvider>
            <ResearchPanel onClose={vi.fn()} conversation={{ id: "c", userId: "u", title: "研究", historyEnabled: true, createdAt: 1, updatedAt: 1 }}
                spaceId={null} sources={sources} models={models} onOpen={() => { throw Error("未保存"); }} />
        </EscapeLayerProvider>);
        const items = () => Array.from(ctx.document.querySelectorAll<HTMLElement>('[data-ask-source="shared"] [role="checkbox"]'));
        await ctx.actFlush(() => items()[1].click());
        expect(ctx.document.body.textContent).toContain("移除 · 复用资料 · 第 1 版");
        expect(ctx.document.body.textContent).toContain("已通过另一处资料选择同一版本");
        await ctx.actFlush(() => items()[0].click());
        expect(items().map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "true"]);
        await ctx.actFlush(() => items()[1].click());
        await ctx.actFlush(() => items()[0].click());
        expect(ctx.document.body.textContent).toContain("移除 · 原空间资料 · 第 2 版");
    }));
});
