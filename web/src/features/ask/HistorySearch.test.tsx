import { expect, test, vi } from "vitest";
import * as appState from "../../app/state.tsx";
import { withMounted } from "../../testing/react.ts";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { useHistorySearch } from "./HistorySearch.tsx";

test("文档换版、锁定及换账号废弃选择、命中和迟到的候选及结果", async () => {
    const history: never[] = [];
    function Harness() {
        const search = useHistorySearch("", null, undefined, history);
        return <>{search.controls}{search.remote && search.results(() => {})}</>;
    }
    await withMounted(async (ctx) => {
        let update!: (event: { documentId: string }) => void;
        let lock!: (event: { documentId?: string }) => void;
        const session = (userId: string) => ({
            userId, isCurrent: () => true,
            documentEvents: {
                subscribeAll(fn: typeof update) { update = fn; return () => {}; },
                subscribeLock(fn: typeof lock) { lock = fn; return () => {}; },
            },
        });
        let authSession = session("first");
        const state = vi.spyOn(appState, "useOptionalAppState").mockImplementation(() => ({
            authSession, authConfirmed: true, user: { id: authSession.userId },
        } as unknown as ReturnType<typeof appState.useOptionalAppState>));
        const lateFacets = Promise.withResolvers<Response>();
        const lateHits = Promise.withResolvers<Response>();
        const facets = (label: string) => Response.json({ status: true, data: {
            models: [], documents: label ? [{ id: "d", label }] : [],
        } });
        const hits = () => Response.json({ status: true, data: {
            items: [{ conversationId: "c", title: "旧命中", snippet: "旧命中", messageId: null }],
            total: 1, nextCursor: null,
        } });
        let requests = 0;
        let pages = 0;
        const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
            if (String(url).includes("/facets")) {
                requests++;
                if (requests === 2) return lateFacets.promise;
                return facets(requests === 1 ? "原文档" : requests === 3 ? "新版文档" : "");
            }
            return ++pages === 1 ? hits() : lateHits.promise;
        });
        const select = (label: string) => ctx.actFlush(() => {
            const option = Array.from(ctx.document.querySelectorAll("option")).find((el) => el.textContent === label)!;
            const input = option.closest("select")!;
            input.value = option.value;
            input.dispatchEvent(new Event("change", { bubbles: true }));
        });
        try {
            await ctx.render(<EscapeLayerProvider><Harness /></EscapeLayerProvider>);
            await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>("button[aria-expanded]").click());
            await select("有文档");
            await select("原文档");
            await ctx.actFlush(() => {}, 240);
            expect(ctx.document.body.textContent).toContain("旧命中");
            await ctx.actFlush(() => update({ documentId: "d" }));
            expect(ctx.document.body.textContent).not.toMatch(/原文档|旧命中/);
            await ctx.actFlush(() => lock({}));
            await ctx.actFlush(() => lateFacets.resolve(facets("过期文档")));
            expect(ctx.document.body.textContent).not.toContain("过期文档");
            await select("新版文档");
            await ctx.actFlush(() => {}, 240);
            expect(pages).toBe(2);
            await ctx.actFlush(() => lock({ documentId: "d" }));
            await ctx.actFlush(() => lateHits.resolve(hits()));
            expect(ctx.document.body.textContent).not.toMatch(/新版文档|旧命中/);
            expect(ctx.document.body.textContent).toContain("请重新选择文档");
            authSession = session("second");
            await ctx.render(<EscapeLayerProvider><Harness /></EscapeLayerProvider>);
            expect(ctx.document.body.textContent).not.toMatch(/请重新选择文档|指定文档/);
        } finally {
            state.mockRestore();
            fetch.mockRestore();
        }
    });
});

test("历史翻页断网保留前页，重试沿用游标；权限失效清除旧命中", async () => {
    const history: never[] = [];
    const requests: string[] = [];
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        const cursor = new URL(String(url), "http://localhost").searchParams.get("cursor") ?? "";
        requests.push(cursor);
        if (requests.length === 2) throw new TypeError("离线");
        if (cursor === "end") return Response.json({ status: false, message: "不可用" }, { status: 404 });
        return Response.json({ status: true, data: {
            total: 3, nextCursor: cursor ? "end" : "next",
            items: [{ conversationId: cursor || "first", title: "海岸", snippet: cursor ? "新命中" : "已读", messageId: null }],
        } });
    });
    function Harness() {
        const search = useHistorySearch("海岸", null, undefined, history);
        return <>{search.results(vi.fn())}</>;
    }
    try {
        await withMounted(async (ctx) => {
            await ctx.render(<Harness />);
            await ctx.actFlush(() => {}, 240);
            const more = () => ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>(".ask-history-hits > button:last-child").click(), 12);
            await more();
            expect(ctx.host.textContent).toContain("已读");
            expect(ctx.host.textContent).toContain("离线");
            await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>('[role="alert"] button').click(), 12);
            expect(ctx.host.textContent).toContain("新命中");
            expect(ctx.host.textContent).toContain("已读");
            await more();
            expect(requests).toEqual(["", "next", "next", "end"]);
            expect(ctx.host.textContent).not.toMatch(/已读|新命中/);
            expect(ctx.host.textContent).toContain("不可用");
        });
    } finally {
        fetch.mockRestore();
    }
});

test("收藏对话与消息共用入口，按显示名选择并提交稳定来源", async () => {
    const history: never[] = [];
    function Harness() {
        const search = useHistorySearch("", null, undefined, history);
        return <>{search.controls}{search.remote && search.results(() => {})}</>;
    }
    await withMounted(async (ctx) => {
        const original = globalThis.fetch;
        const queries: URLSearchParams[] = [];
        globalThis.fetch = async (url) => {
            const path = new URL(String(url), "http://localhost");
            const facets = path.pathname.endsWith("/facets");
            if (!facets) queries.push(path.searchParams);
            return Response.json({ status: true, data: facets ? {
                models: [{ modelId: "model-key", providerId: "provider-key", label: "同名 · 服务二" }],
                documents: [{ id: "doc-key", label: "同名 · 文件夹二" }],
            } : {
                items: [
                    { conversationId: "c", title: "标题", snippet: "标题", messageId: null },
                    { conversationId: "c", title: "标题", snippet: "正文", messageId: "a", role: "assistant", createdAt: 1 },
                ], total: 2, nextCursor: null,
            } });
        };
        try {
            await ctx.render(<EscapeLayerProvider><Harness /></EscapeLayerProvider>);
            const select = (label: string) => ctx.actFlush(() => {
                const option = Array.from(ctx.document.querySelectorAll("option")).find((el) => el.textContent === label)!;
                const input = option.closest("select")!;
                input.value = option.value;
                input.dispatchEvent(new Event("change", { bubbles: true }));
            });
            const trigger = ctx.mustQuery<HTMLButtonElement>('button[aria-expanded]');
            expect(ctx.document.querySelector('[aria-label="历史分类"]')).toBeNull();
            await ctx.actFlush(() => trigger.click());
            await select("全部收藏");
            await ctx.actFlush(() => {}, 240);
            expect(Object.fromEntries(queries[0])).toEqual({ view: "favorite" });
            expect(ctx.document.body.textContent).toContain("收藏对话");
            expect(ctx.document.body.textContent).toContain("收藏消息");
            expect(trigger.getAttribute("aria-expanded")).toBe("true");
            await select("同名 · 服务二");
            await select("有文档");
            await select("同名 · 文件夹二");
            await ctx.actFlush(() => {}, 240);
            expect(Object.fromEntries(queries.at(-1)!)).toEqual({
                view: "favorite", modelId: "model-key", providerId: "provider-key",
                hasDocument: "true", documentId: "doc-key",
            });
            await select("对话");
            await ctx.actFlush(() => {}, 240);
            expect(Object.fromEntries(queries.at(-1)!)).toEqual({ view: "favorite", scope: "title" });
            expect(trigger.textContent).toContain("2");
            await ctx.actFlush(() => trigger.click());
            await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>('[aria-label="清除筛选"]').click());
            expect(ctx.host.querySelector(".ask-history-hits")).toBeNull();
            expect(trigger.textContent).not.toContain("2");
        } finally {
            globalThis.fetch = original;
        }
    });
});
