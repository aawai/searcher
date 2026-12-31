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

test.each([true, false])("渠道未返回时不承诺仅访问指定站点，也不能提交未确定的联网范围（渠道可用：%s）", async (available) => {
    const channel = Promise.withResolvers<Response>();
    await withMockFetch(async (input) => requestPath(input).endsWith("/channel")
        ? channel.promise : okEnvelopeResponse([]), () => withMounted(async (ctx) => {
        const { ResearchPanel } = await import("./ResearchPanel.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<EscapeLayerProvider>
            <ResearchPanel onClose={vi.fn()} onOpen={vi.fn()} models={models} sources={[]} spaceId={null}
                conversation={{ id: "c", userId: "u", title: "核对", historyEnabled: true, createdAt: 1, updatedAt: 1 }} />
        </EscapeLayerProvider>);
        expect(ctx.document.body.textContent).not.toContain("不访问网页");
        await ctx.actFlush(() => {
            const [plan, pages] = ctx.document.querySelectorAll<HTMLTextAreaElement>("textarea");
            setInputValue(plan, "查证报告");
            setInputValue(pages, "https://example.com");
        });
        const submit = ctx.mustQuery<HTMLButtonElement>('[data-ask-action="research-submit"]');
        expect(submit.disabled).toBe(true);
        expect(ctx.document.body.textContent).not.toContain("仅访问指定站点");
        await ctx.actFlush(() => channel.resolve(available
            ? okEnvelopeResponse({ search: { name: "指定渠道", version: "v" } })
            : new Response(null, { status: 503 })));
        if (available) {
            expect(ctx.document.body.textContent).toContain("仅研究计划发送给 指定渠道");
        } else {
            expect(submit.disabled).toBe(true);
            await ctx.actFlush(() => Array.from(ctx.document.querySelectorAll("button"))
                .find((b) => b.textContent === "不搜索全网")!.click());
            expect(ctx.document.body.textContent).toContain("仅访问指定站点");
        }
        expect(submit.disabled).toBe(false);
    }));
});

test("进度临时失败可重试，恢复后清除提示，暂停被拒后停止请求", async () => {
    let reads = 0;
    await withMockFetch(async (input) => {
        if (requestPath(input).endsWith("/control")) return new Response(null, { status: 403 });
        if (++reads === 1) return new Response(null, { status: 503 });
        return okEnvelopeResponse({ revision: 1, paused: false, status: "running", evidenceCount: 3 });
    }, () => withMounted(async (ctx) => {
        const { ResearchProgress } = await import("./ResearchPanel.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<EscapeLayerProvider><ResearchProgress taskId="a" onDetails={vi.fn()} /></EscapeLayerProvider>);
        const click = (label: string) => ctx.actFlush(() =>
            Array.from(ctx.document.querySelectorAll("button")).find((b) => b.textContent === label)!.click());
        expect(ctx.mustQuery('[role="alert"]').textContent).toContain("请求失败");
        await click("重试");
        expect(ctx.document.querySelector('[role="alert"]')).toBeNull();
        expect(ctx.document.body.textContent).toContain("3 条证据");
        await click("暂停");
        expect(reads).toBe(2);
        expect(ctx.document.body.textContent).not.toMatch(/详情|重试|3 条证据/);
    }));
});

test("联网默认值只适用于新研究，保留手动选择并服从空间禁用", async () => {
    await withMockFetch(async (input) => okEnvelopeResponse(
        requestPath(input).endsWith("/channel") ? { search: { name: "搜索", version: "v" } } : [],
    ), () => withMounted(async (ctx) => {
        // Load UI modules only after withMounted installs the DOM.
        const { ResearchPanel } = await import("./ResearchPanel.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const render = (off: boolean) => ctx.render(
            <EscapeLayerProvider>
                <ResearchPanel onClose={vi.fn()} onOpen={vi.fn()} models={models} sources={[]}
                    conversation={{ id: "c", userId: "u", title: "测试", historyEnabled: true, spaceId: "s", createdAt: 1, updatedAt: 1 }}
                    spaceId="s" toolPreference={off ? "off" : "ask"} />
            </EscapeLayerProvider>,
        );
        const web = () => ctx.mustQuery<HTMLElement>('[role="checkbox"]');
        await render(true);
        expect(web().getAttribute("aria-checked")).toBe("false");
        await render(false);
        expect(web().getAttribute("aria-checked")).toBe("true");
        await ctx.actFlush(() => web().click());
        await render(false);
        expect(web().getAttribute("aria-checked")).toBe("false");
        await ctx.actFlush(() => web().click());
        await render(true);
        expect(web().getAttribute("aria-checked")).toBe("false");
    }));
});

test("重启研究沿用指定网页范围，不因渠道可用扩大联网授权", async () => {
    await withMockFetch(async (input) => {
        const url = requestPath(input);
        if (url.includes("/history/")) return okEnvelopeResponse([{ taskId: "a", plan: "核对", createdAt: 1 }]);
        if (url.endsWith("/channel")) return okEnvelopeResponse({ search: { name: "搜索", version: "v" } });
        if (!url.endsWith("/research/a")) return okEnvelopeResponse([]);
        return okEnvelopeResponse({
            request: { plan: "核对", pages: ["https://example.org"], sources: [], web: false },
            task: { status: "succeeded", attempts: [], budget: { maxCalls: 2 } },
            evidence: [], gaps: [], finished: true,
        });
    }, () => withMounted(async (ctx) => {
        // Load UI modules only after withMounted installs the DOM.
        const { ResearchPanel } = await import("./ResearchPanel.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<EscapeLayerProvider>
            <ResearchPanel onClose={vi.fn()} onOpen={vi.fn()} models={models} sources={[]} spaceId={null}
                conversation={{ id: "c", userId: "u", title: "核对", historyEnabled: true, createdAt: 1, updatedAt: 1 }} />
        </EscapeLayerProvider>);
        await ctx.actFlush(() => Array.from(ctx.document.querySelectorAll("button")).find((b) => b.textContent === "重新研究")!.click());
        expect(ctx.mustQuery('[role="checkbox"]').getAttribute("aria-checked")).toBe("false");
    }));
});

test("会话进度卡可查看详情、按版本暂停和确认中止，不展示证据原文", async () => {
    let paused = false;
    let cancelled = false;
    const details = vi.fn();
    await withMockFetch(async (input, init) => {
        const url = requestPath(input);
        if (url.endsWith("/control")) {
            expect(JSON.parse(String(init?.body))).toEqual({ paused: true, revision: 2 });
            paused = true;
        }
        if (url === "/api/ai/tasks/a/cancel") cancelled = true;
        return okEnvelopeResponse({
            revision: 2, paused, status: "running", step: "交叉核验", evidenceCount: 2,
        });
    }, () => withMounted(async (ctx) => {
        // Load UI modules only after withMounted installs the DOM.
        const { ResearchProgress } = await import("./ResearchPanel.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<EscapeLayerProvider><ResearchProgress taskId="a" onDetails={details} /></EscapeLayerProvider>);
        const click = (label: string) => ctx.actFlush(() =>
            Array.from(ctx.document.querySelectorAll("button")).find((b) => b.textContent === label)!.click());
        expect(ctx.document.body.textContent).toContain("交叉核验");
        expect(ctx.document.body.textContent).toContain("2 条证据");
        await click("详情");
        expect(details).toHaveBeenCalledWith("a");
        await click("暂停");
        expect(ctx.document.body.textContent).toContain("已暂停");
        await click("中止");
        expect(cancelled).toBe(false);
        await click("中止研究");
        expect(cancelled).toBe(true);
    }));
});

test("研究范围变更无需重复确认；校验调用上限和全网渠道", async () => {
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
                const [web] = Array.from(
                    ctx.document.querySelectorAll<HTMLElement>(
                        '[role="checkbox"]',
                    ),
                );
                await ctx.actFlush(async () => {
                    setInputValue(plan, "查证新报告");
                    setInputValue(pages, "https://example.com/report");
                });
                // V2.1 M4: no redundant second approval checkbox; valid plan + source/page enables submit immediately.
                expect(button("开始研究").disabled).toBe(false);
                const calls = ctx.mustQuery<HTMLInputElement>('input[type="number"]');
                const limits = calls.closest("details")!;
                expect(limits.open).toBe(false);
                await click(limits.querySelector("summary")!);
                await ctx.actFlush(() => setInputValue(calls, "0"));
                expect(button("开始研究").disabled).toBe(true);
                await ctx.actFlush(() => setInputValue(calls, "1"));
                expect(ctx.mustQuery('[role="status"]').textContent).toContain("部分证据");
                await ctx.actFlush(async () =>
                    setInputValue(pages, "https://other.example.com/report"),
                );
                expect(button("开始研究").disabled).toBe(false);
                await click(web);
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
    let unauthorizedReads = 0;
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
            ? [{ taskId: "A", plan: "第一份研究", createdAt: 1 }, { taskId: "B", plan: "第二份研究", createdAt: 2 }] : []);
        if (url.endsWith("/channel")) return okEnvelopeResponse({ search: null });
        if (url.endsWith("/control")) {
            denied = true;
            return new Response(null, { status: 403 });
        }
        if (denied) {
            unauthorizedReads++;
            return new Response(null, { status: 403 });
        }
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
        const chooseHistory = async (labelIncludes: string) => {
            const trigger = ctx.mustQuery<HTMLButtonElement>('[aria-label="研究记录"]');
            await ctx.actFlush(() => trigger.click());
            const option = Array.from(ctx.document.querySelectorAll<HTMLElement>('[role="option"]'))
                .find((el) => el.textContent?.includes(labelIncludes));
            expect(option).toBeTruthy();
            await ctx.actFlush(() => option!.click());
        };
        await chooseHistory("第二份研究");
        save.resolve(okEnvelopeResponse({ messageId: "report" }));
        await ctx.actFlush(async () => { await save.promise; });
        expect(opened).toEqual([]);
        expect(ctx.document.body.textContent).toContain("摘录-B");
        await chooseHistory("新研究");
        await ctx.actFlush(() => {
            const [plan, pages] = ctx.document.querySelectorAll<HTMLTextAreaElement>('textarea[data-slot="textarea"]');
            setInputValue(plan, "核对报告");
            setInputValue(pages, "https://example.com/report");
        });
        const button = Array.from(ctx.document.querySelectorAll("button")).find((b) => b.textContent?.includes("开始研究"))!;
        expect(button.disabled).toBe(false);
        await ctx.actFlush(() => button.click());
        expect(submitted).toBe(true);
        await chooseHistory("第二份研究");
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
        await ctx.actFlush(() => setInputValue(ctx.mustQuery<HTMLTextAreaElement>('textarea[data-slot="textarea"]'), "保留我的修改"));
        await ctx.actFlush(() => ctx.mustQuery('fieldset [role="checkbox"]').click());
        await render("s", true);
        expect(ctx.mustQuery<HTMLTextAreaElement>('textarea[data-slot="textarea"]').value).toBe("保留我的修改");
        expect(ctx.mustQuery('fieldset [role="checkbox"]').getAttribute("aria-checked")).toBe("false");
        await clickAction("确认范围并继续");
        expect(ctx.document.body.textContent).not.toContain("摘录-B");
        expect(ctx.document.querySelector('textarea[data-slot="textarea"]')).toBeNull();
        expect(unauthorizedReads).toBe(0);
        denied = false;
        running = false;
        await chooseHistory("第一份研究");
        await chooseHistory("第二份研究");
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
