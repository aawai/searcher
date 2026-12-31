import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { errorEnvelopeResponse, okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import { setInputValue } from "./test-helpers.ts";
import type { GalleryItem } from "@shared/ai/image-studio.ts";

const app = vi.hoisted(() => ({
    user: { id: "owner" },
    deviceLocalAppearanceOverride: false,
    settleAppearanceSync: vi.fn(),
    setAppearance: vi.fn(),
}));
vi.mock("../../app/state.tsx", () => ({ useOptionalAppState: () => app, useAppState: () => app }));

// UI primitives require the DOM installed by withMounted before importing.
const actions = { conversationId: null, compose: vi.fn(), open: vi.fn() };
const item: GalleryItem = {
    type: "image-result", imageId: "a", sourceId: null, messageId: "message", assetId: "asset",
    conversationId: "origin", title: "Summer", prompt: "Sky", position: 1, size: "1536x1024",
    modelId: "draw", modelPk: "model", providerName: "paint", taskId: "task",
    mimeType: "image/png", bytes: 25, createdAt: Date.now(),
};

const currentVersion = {
    id: item.imageId, messageId: item.messageId, conversationId: item.conversationId,
    createdAt: item.createdAt, sourceId: null,
};

test("图库触底后跨页归并本地日期，搜索防抖并重置游标", async () => {
    const yesterday = new Date(item.createdAt);
    yesterday.setDate(yesterday.getDate() - 1);
    const requests: URLSearchParams[] = [];
    await withMockFetch(async (url) => {
        const params = new URL(requestPath(url), "https://example.com").searchParams;
        requests.push(params);
        const more = params.has("cursor");
        return okEnvelopeResponse({
            items: more ? [
                { ...item, imageId: "b", position: 2, size: "auto" },
                { ...item, imageId: "c", taskId: "other", createdAt: yesterday.getTime() },
                { ...item, imageId: "d", createdAt: new Date(2019, 1, 1).getTime() },
            ] : [item],
            next: more ? null : "next", total: 4, bytes: 100,
        });
    }, () => withMounted(async (ctx) => {
        const { ImageGallery } = await import("./ImageGallery.tsx");
        let intersect!: () => void;
        vi.stubGlobal("IntersectionObserver", class {
            constructor(callback: IntersectionObserverCallback) {
                intersect = () => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
            }
            observe() {}
            disconnect() {}
        });
        try {
            const pick = vi.fn();
            await ctx.render(<ImageGallery actions={actions} pick={pick} />);
            expect(ctx.mustQuery("img").getAttribute("src")).toContain("view=thumb");
            expect(ctx.host.textContent).toContain("加载更多");
            await ctx.actFlush(intersect);
            expect(requests[1].get("cursor")).toBe("next");
            await ctx.actFlush(() => ctx.mustQuery('button[aria-label="Sky，第 1 张"]').click());
            await ctx.actFlush(() => ctx.mustQuery('button[aria-label="Sky，第 2 张"]').click());
            await ctx.actFlush(() => ctx.mustQuery('button[aria-label="Sky，第 3 张"]').click());
            expect(pick.mock.calls.map(([image]) => image.imageId)).toEqual(["a", "b", "c"]);
            expect(Array.from(ctx.host.querySelectorAll("h3"), (h) => h.textContent)).toEqual([
                "今天 2 张", "昨天 1 张", "2019 年 2 月 1 日 1 张",
            ]);
            const input = ctx.mustQuery<HTMLInputElement>("input");
            await ctx.actFlush(() => setInputValue(input, "Sk", ctx.env.win));
            await ctx.actFlush(() => setInputValue(input, " Sky ", ctx.env.win));
            expect(requests).toHaveLength(2);
            await ctx.actFlush(() => {}, 300);
            expect(requests.map(String)).toEqual(["", "cursor=next", "q=Sky"]);
            expect(ctx.host.querySelectorAll("img")).toHaveLength(1);
        } finally {
            vi.unstubAllGlobals();
        }
    }));
});

test("详情一键设为壁纸并反馈，切换本地存储时中断云端写入", async () => {
    const uploads: string[] = [];
    await withMockFetch(async (url) => {
        const path = requestPath(url);
        if (path.endsWith("/versions")) return okEnvelopeResponse([currentVersion]);
        if (path === "/api/ai/spaces") return okEnvelopeResponse([{ id: "s", name: "Project" }]);
        if (path === "/api/wallpaper") {
            uploads.push(path);
            return okEnvelopeResponse({ url: "/wallpaper/new" });
        }
        return new Response("sample", { headers: { "Content-Type": "image/png" } });
    }, () => withMounted(async (ctx) => {
        const { ImageDetail } = await import("./ImageGallery.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const render = () => ctx.render(<EscapeLayerProvider>
            <ImageDetail actions={actions} part={item} origin={item} removed={vi.fn()} />
        </EscapeLayerProvider>);
        await render();
        const apply = ctx.mustQuery('button[data-agent-confirm="设为壁纸"]');
        await ctx.actFlush(() => apply.click());
        expect(ctx.document.body.textContent).toContain("已设为壁纸");
        expect(app.setAppearance).toHaveBeenCalledWith({ wallpaper: "/wallpaper/new" });
        const sync = Promise.withResolvers<void>();
        app.settleAppearanceSync.mockReturnValueOnce(sync.promise);
        try {
            await ctx.actFlush(() => apply.click());
            app.deviceLocalAppearanceOverride = true;
            await render();
            await ctx.actFlush(() => sync.resolve());
            expect(ctx.mustQuery("[role=alert]").textContent).toContain("设置已更改");
            expect(uploads).toHaveLength(1);
            expect(app.setAppearance).toHaveBeenCalledOnce();
            await ctx.actFlush(() => ctx.mustQuery('[aria-label="更多图片操作"]').click());
            const source = Array.from(ctx.document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
                .find((entry) => entry.textContent === "存为空间参考图");
            expect(source).toBeDefined();
            await ctx.actFlush(() => source!.click());
            expect(ctx.query('[aria-label="另存方式"]')).toBeNull();
            expect(ctx.mustQuery<HTMLButtonElement>('button[data-agent-confirm="另存为空间参考图"]').disabled).toBe(true);
            expect(ctx.mustQuery<HTMLInputElement>('input').value).toBe("Sky");
        } finally {
            app.deviceLocalAppearanceOverride = false;
        }
    }));
});


test("图库保留过滤与滚动位置，缩略图可原位重试，键盘分页后焦点跟随首张新图", () => {
    const second = { ...item, imageId: "b", taskId: "b-task", size: "auto", prompt: "Sky two" };
    let attempt = 0;
    return withMockFetch(async url => {
        const path = requestPath(url);
        if (path.endsWith("/versions")) return okEnvelopeResponse([]);
        if (path.includes("cursor=next") && !attempt++) throw new TypeError("offline");
        return okEnvelopeResponse({ items: path.includes("cursor=next") ? [second] : [item],
            total: 2, bytes: 50, next: path.includes("cursor=next") ? null : "next" });
    }, () => withMounted(async ctx => {
        const { ImageGallery } = await import("./ImageGallery.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const render = (blocked?: string) => ctx.render(<EscapeLayerProvider>
            <ImageGallery actions={actions} revokedImageIds={blocked ? new Set([blocked]) : undefined} />
        </EscapeLayerProvider>);
        await render();
        const input = ctx.mustQuery<HTMLInputElement>('[data-ask-field="gallery-search"]');
        await ctx.actFlush(() => setInputValue(input, "Sky", ctx.env.win), 300);
        await ctx.actFlush(() => {}, 270);
        const original = ctx.mustQuery("img");
        expect(original.getAttribute("src")).toContain("view=grid");
        await ctx.actFlush(() => { original.dispatchEvent(new Event("error")); });
        const retry = ctx.mustQuery('[data-ask-action="retry-thumbnail"]');
        await ctx.actFlush(() => retry.click());
        expect(ctx.mustQuery("img")).not.toBe(original);
        expect(ctx.query("[data-ask-image-detail]")).toBeNull();
        const more = ctx.mustQuery('[data-ask-action="gallery-more"]');
        more.focus();
        await ctx.actFlush(() => more.click());
        expect(ctx.query("[role=alert]")).not.toBeNull();
        expect(ctx.document.activeElement).toBe(more);
        await ctx.actFlush(() => more.click());
        const tile = ctx.mustQuery('[data-ask-gallery-image="b"]');
        expect(ctx.document.activeElement).toBe(tile);
        expect(ctx.host.querySelectorAll("[data-ask-gallery-day]")).toHaveLength(1);
        const wall = ctx.mustQuery("[data-ask-gallery-scroll]");
        wall.scrollTop = 340;
        await ctx.actFlush(() => tile.click());
        expect(wall.isConnected).toBe(true);
        expect(ctx.document.activeElement).toBe(ctx.mustQuery('[data-ask-action="image-back"]'));
        expect(ctx.mustQuery('[data-ask-image-detail="b"] a[download]').getAttribute("href")).toBe("/api/ai/images/b/file?view=download");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-back"]').click());
        expect(ctx.document.activeElement).toBe(tile);
        expect(wall.scrollTop).toBe(340);
        expect(input.value).toBe("Sky");
        await ctx.actFlush(() => tile.click());
        await render(second.taskId);
        expect(ctx.query("[data-ask-image-detail]")).toBeNull();
        expect(tile.isConnected).toBe(false);
        await render();
        expect(ctx.query('[data-ask-gallery-image="b"]')).toBeNull();
    }));
});

test("版本比较只按点击顺序读取原图，失败可重试，修改与返回指向正确消息", () => {
    const versions = [
        { id: "parent", conversationId: "old", messageId: "m1", sourceId: null },
        { id: item.imageId, conversationId: item.conversationId, messageId: item.messageId, sourceId: "parent" },
    ];
    return withMockFetch(async () => okEnvelopeResponse(versions), () => withMounted(async ctx => {
        const { ImageDetail } = await import("./ImageGallery.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const { createAgent } = await import("@ui-sdk/react/agent");
        const agent = createAgent();
        const open = vi.fn(), compose = vi.fn();
        await ctx.render(<EscapeLayerProvider><ImageDetail part={{ ...item, prompt: "字".repeat(4000) }} origin={item}
            actions={{ ...actions, open, compose }} removed={vi.fn()} /></EscapeLayerProvider>);
        expect(ctx.mustQuery("[data-ask-image-prompt]").textContent).toHaveLength(4000);
        await ctx.actFlush(async () => {
            const result = await agent.act({ steps: [{ ref: "版本比较", action: "press" }] });
            expect(result.ok, result.error?.message).toBe(true);
        });
        const row = ctx.mustQuery('[data-ask-image-version="parent"]');
        await ctx.actFlush(() => row.querySelector<HTMLElement>('[data-ask-action="compare-version"]')!.click());
        expect(ctx.document.querySelector('img[src*="view=original"]')).toBeNull();
        const preview = ctx.mustQuery('[data-ask-image-preview="parent"]');
        await ctx.actFlush(() => preview.click());
        const img = ctx.document.querySelector<HTMLImageElement>('img[src*="view=original"]')!;
        expect(img.getAttribute("src")).toBe("/api/ai/images/parent/file?view=original");
        await ctx.actFlush(() => { img.dispatchEvent(new Event("error")); });
        await ctx.actFlush(() => ctx.document.querySelector<HTMLElement>('[data-ask-action="retry-original"]')!.click());
        expect(ctx.document.querySelector('img[src*="view=original"]')?.getAttribute("src")).toBe(img.getAttribute("src"));
        await ctx.actFlush(() => ctx.document.querySelector<HTMLElement>('[aria-label="关闭预览"]')!.click());
        await ctx.actFlush(() => [...row.querySelectorAll("button")].find(b => b.textContent?.includes("修改"))!.click());
        expect(compose).toHaveBeenCalledWith(expect.objectContaining({ sourceId: "parent", sourceTaskId: "m1", edit: true }));
        await ctx.actFlush(() => [...row.querySelectorAll("button")].find(b => b.textContent === "回原消息")!.click());
        expect(open).toHaveBeenLastCalledWith("old", "m1");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-origin"]').click());
        expect(open).toHaveBeenLastCalledWith(item.conversationId, item.messageId);
    }));
});



test("原消息核实断网后再读返回 404，清空已获版本与整页缓存图", () => {
    let reads = 0;
    return withMockFetch(async input => {
        const path = requestPath(input);
        if (path.endsWith("/versions")) return okEnvelopeResponse([currentVersion]);
        if (path.includes("/images?")) return okEnvelopeResponse({ items: [item], total: 1, bytes: 25, next: null });
        if (path.includes("/tasks/")) return okEnvelopeResponse({ taskId: item.taskId, kind: "image-generation", status: "partial",
            conversationId: item.conversationId, attempts: [{ status: "settled" }] });
        if (!reads++) throw new TypeError("offline");
        return errorEnvelopeResponse("原会话删除", 404);
    }, () => withMounted(async ctx => {
        const { ImageGallery } = await import("./ImageGallery.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<EscapeLayerProvider><ImageGallery actions={actions} /></EscapeLayerProvider>);
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-gallery-image]").click());
        expect(ctx.host.textContent).toContain("编辑此图");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="verify-image-reuse"]').click());
        expect(reads).toBe(2);
        expect(ctx.query("img, a[download], [data-ask-image-detail]")).toBeNull();
        expect(ctx.mustQuery('[role="alert"]').textContent).toContain("重新加载图库");
    }));
});

function blocked(revisions: Record<string, number>) {
    return Object.assign(new Set(Object.keys(revisions)), { revision: (id: string) => revisions[id] ?? 0 });
}

test("重新打开历史图片时旧列表不能代替版本核实，独立确权后可比较但不可重发", () => {
    const delayed = Promise.withResolvers<Response>();
    let versions = 0;
    let tasks = 0;
    return withMockFetch(async input => {
        const path = requestPath(input);
        if (path.endsWith("/versions")) {
            if (++versions === 1) return okEnvelopeResponse([{ ...currentVersion, conversationId: "other" }]);
            return versions === 2 ? delayed.promise : okEnvelopeResponse([currentVersion]);
        }
        if (path.includes("/tasks/")) {
            if (++tasks === 1) return errorEnvelopeResponse("已过期", 404);
            throw new TypeError("offline");
        }
        return okEnvelopeResponse({ items: [item], total: 1, bytes: 25, next: null });
    }, () => withMounted(async ctx => {
        const { ImageGallery } = await import("./ImageGallery.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<EscapeLayerProvider><ImageGallery actions={actions} /></EscapeLayerProvider>);
        const open = () => ctx.actFlush(() => ctx.mustQuery('[data-ask-gallery-image="a"]').click());
        const more = '[data-ask-action="image-detail-more"]';
        await open();
        expect(ctx.query(more)).toBeNull();
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-back"]').click());
        await open();
        expect(ctx.query(more)).toBeNull();
        expect(ctx.host.textContent).not.toContain("编辑此图");
        await ctx.actFlush(() => delayed.reject(new TypeError("offline")));
        expect(ctx.query(more)).toBeNull();
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-version-retry"]').click());
        expect(ctx.query('[data-ask-action="image-compare"]')).not.toBeNull();
        await ctx.actFlush(() => ctx.mustQuery(more).click());
        expect(ctx.document.querySelector('[data-ask-action="image-regenerate"], [data-ask-action="image-reuse-prompt"]')).toBeNull();
        expect(ctx.document.querySelector('[data-ask-action="image-save-document"]')).not.toBeNull();
    }));
});

test("会话预览也需独立核实本图，任务已过期可管理已授权图片但不可复用", () => {
    const first = Promise.withResolvers<Response>();
    let versions = 0;
    return withMockFetch(async input => {
        if (requestPath(input).endsWith("/versions")) {
            if (++versions === 1) return first.promise;
            throw new TypeError("offline");
        }
        return errorEnvelopeResponse("过期", 404);
    }, () => withMounted(async ctx => {
        const { ImageDetail } = await import("./ImageGallery.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const render = (visit: number) => ctx.render(<EscapeLayerProvider>
            <ImageDetail key={visit} part={item} actions={{ ...actions, conversationId: item.conversationId }} removed={vi.fn()} />
        </EscapeLayerProvider>);
        const more = '[data-ask-action="image-detail-more"]';
        await render(1);
        expect(ctx.query(more)).toBeNull();
        await ctx.actFlush(() => first.resolve(okEnvelopeResponse([{ ...currentVersion, messageId: item.taskId }])));
        expect(ctx.query('[data-ask-action="image-compare"]')).not.toBeNull();
        await ctx.actFlush(() => ctx.mustQuery(more).click());
        expect(ctx.document.querySelector('[data-ask-action="image-regenerate"], [data-ask-action="image-reuse-prompt"]')).toBeNull();
        expect(ctx.document.querySelector('[data-ask-action="image-save-document"]')).not.toBeNull();
        await render(2);
        expect(ctx.query(more)).toBeNull();
        expect(ctx.host.textContent).not.toContain("编辑此图");
        expect(ctx.query('[data-ask-action="image-version-retry"]')).not.toBeNull();
    }));
});

test("图库新列表仅授权查看和下载过期任务图片，后续新撤权与再次撤权分别生效", () => {
    const other = { ...item, imageId: "b", taskId: "other", messageId: "other-message" };
    return withMockFetch(async input => {
        const path = requestPath(input);
        if (path.endsWith("/versions")) return okEnvelopeResponse([]);
        if (path.includes("/tasks/")) return errorEnvelopeResponse("已过期", 404);
        return okEnvelopeResponse({ items: [item, other], total: 2, bytes: 50, next: null });
    }, () => withMounted(async ctx => {
        const { ImageGallery } = await import("./ImageGallery.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const render = (ids: Record<string, number>, key = 1, pick?: () => void) => ctx.render(<EscapeLayerProvider>
            <ImageGallery key={key} actions={actions} revokedImageIds={blocked(ids)} pick={pick} />
        </EscapeLayerProvider>);
        await render({});
        const open = () => ctx.actFlush(() => ctx.mustQuery('[data-ask-gallery-image="a"]').click());
        await open();
        expect(ctx.query('[data-ask-action="image-detail-more"]')).toBeNull();
        expect(ctx.query('a[download]')).not.toBeNull();
        await render({ task: 1 });
        expect(ctx.query('[data-ask-gallery-image="a"], a[download]')).toBeNull();
        await render({ task: 1 }, 2);
        await open();
        expect(ctx.host.textContent).not.toContain("编辑此图");
        expect(ctx.query('[data-ask-action="image-detail-more"]')).toBeNull();
        await render({ task: 1, other: 2 }, 2);
        expect(ctx.query('[data-ask-gallery-image="b"]')).toBeNull();
        expect(ctx.mustQuery('a[download]').getAttribute("href")).toContain("/images/a/file");
        await render({ task: 3, other: 2 }, 2);
        expect(ctx.query("img, a[download], [data-ask-image-detail]")).toBeNull();
        await render({ task: 3, other: 2 }, 3, vi.fn());
        expect(ctx.query("[data-ask-gallery-image]")).toBeNull();
    }));
});

test("图库读取中曾撤权，即便新任务快照解除拦截也不恢复旧响应", () => {
    const response = Promise.withResolvers<Response>();
    return withMockFetch(() => response.promise, () => withMounted(async ctx => {
        const { ImageGallery } = await import("./ImageGallery.tsx");
        const render = (ids: Record<string, number>) => ctx.render(<ImageGallery actions={actions} revokedImageIds={blocked(ids)} />);
        await render({});
        await render({ task: 1 });
        await render({});
        await ctx.actFlush(() => response.resolve(okEnvelopeResponse({ items: [item], total: 1, bytes: 25, next: null })));
        expect(ctx.query("[data-ask-gallery-image]")).toBeNull();
        expect(ctx.host.textContent).toContain("图库暂无图片");
    }));
});

test("撤权前发出的图库读取迟到，不为相同任务的新撤权授权", () => {
    const response = Promise.withResolvers<Response>();
    return withMockFetch(() => response.promise, () => withMounted(async ctx => {
        const { ImageGallery } = await import("./ImageGallery.tsx");
        const render = (task: number) => ctx.render(<ImageGallery actions={actions} revokedImageIds={blocked({ task })} />);
        await render(1);
        await render(2);
        await ctx.actFlush(() => response.resolve(okEnvelopeResponse({ items: [item], total: 1, bytes: 25, next: null })));
        expect(ctx.query("[data-ask-gallery-image]")).toBeNull();
        expect(ctx.host.textContent).toContain("图库暂无图片");
    }));
});

test("详情收到 404 时不再提供任何缓存图或操作，显式重试读取新列表", () => {
    let loads = 0;
    return withMockFetch(async url => {
        if (requestPath(url).endsWith("/versions")) return errorEnvelopeResponse("不可见的上游信息", 404);
        if (requestPath(url).includes("/tasks/")) return errorEnvelopeResponse("不可用", 404);
        loads++;
        return okEnvelopeResponse({ items: loads === 1 ? [item] : [], total: loads === 1 ? 1 : 0, bytes: 0, next: null });
    }, () => withMounted(async ctx => {
        const { ImageGallery } = await import("./ImageGallery.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<EscapeLayerProvider><ImageGallery actions={actions} /></EscapeLayerProvider>);
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-gallery-image]").click());
        expect(ctx.query("img, a[download], [data-ask-image-detail]")).toBeNull();
        expect(ctx.mustQuery('[role="alert"]').textContent).not.toContain("不可见的上游信息");
        expect(ctx.document.activeElement).toBe(ctx.mustQuery("input"));
        expect(loads).toBe(1);
        await ctx.actFlush(() => ctx.mustQuery("[data-ask-gallery-scroll] button").click());
        expect(loads).toBe(2);
        expect(ctx.query("[role=alert]")).toBeNull();
        expect(ctx.query("img")).toBeNull();
    }));
});

test("只读阶段仅保留导出、查看与安全删除，删除按经过确认的影响范围提交", () => {
    const writes: unknown[] = [];
    return withMockFetch(async (url, init) => {
        const path = requestPath(url);
        if (path.endsWith("/rollout")) {
            const { aiStage } = await import("@shared/ai/rollout.ts");
            return okEnvelopeResponse(aiStage("read"));
        }
        if (path.endsWith("/versions")) return okEnvelopeResponse([currentVersion]);
        if (path.endsWith("/impact")) return okEnvelopeResponse({ children: 2, copies: 3 });
        if (init?.method === "POST") writes.push({ path, body: JSON.parse(String(init.body)) });
        return okEnvelopeResponse([]);
    }, () => withMounted(async ctx => {
        const { ImageDetail } = await import("./ImageGallery.tsx");
        const { ConfirmedAccountProvider } = await import("../../app/confirmed-account.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const removed = vi.fn();
        await ctx.render(<ConfirmedAccountProvider owner="owner"><EscapeLayerProvider>
            <ImageDetail part={item} origin={item} actions={actions} removed={removed} />
        </EscapeLayerProvider></ConfirmedAccountProvider>);
        expect(ctx.query('[data-agent-confirm="设为壁纸"]')).toBeNull();
        expect(ctx.host.textContent).not.toContain("编辑此图");
        expect(ctx.mustQuery("a[download]").getAttribute("download")).toBe("image-a.png");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-detail-more"]').click());
        expect(ctx.document.querySelectorAll('[role="menuitem"]')).toHaveLength(1);
        await ctx.actFlush(() => ctx.document.querySelector<HTMLElement>('[data-ask-action="image-remove"]')!.click());
        expect(ctx.document.querySelector('[role="alertdialog"]')?.textContent).toContain("2 个衍生版本、3 个共享引用");
        expect(writes).toEqual([]);
        await ctx.actFlush(() => ctx.document.querySelector<HTMLElement>('[data-ask-action="image-remove-confirm"]')!.click());
        expect(writes).toEqual([{ path: "/api/ai/images/a/remove", body: { confirmed: true, copies: 3, children: 2 } }]);
        expect(removed).toHaveBeenCalledOnce();
    }));
});

for (const outcome of ["unknown", "conflict", "expired", "wrong-conversation", "unavailable", "frozen", "settled"] as const) {
    test("图库仅核实选中的历史任务，成功图可编辑下载，复用取决于原批次：" + outcome, () => {
        const reads: string[] = [];
        return withMockFetch(async input => {
            const path = requestPath(input);
            if (path.endsWith("/versions")) return okEnvelopeResponse([currentVersion]);
            if (path.includes("/images?")) return okEnvelopeResponse({ items: [item, { ...item, taskId: "other", imageId: "second" }], total: 2, bytes: 50, next: null });
            reads.push(path);
            if (path.startsWith("/api/ai/conversations/")) return okEnvelopeResponse({ conversation: { id: item.conversationId },
                messages: [{ id: item.messageId, conversationId: item.conversationId, role: "assistant", parts: [item,
                    { type: "image-failed", taskId: item.taskId, position: 2, uncertain: outcome === "frozen" }] }] });
            if (outcome === "unavailable") throw new TypeError("offline");
            return okEnvelopeResponse({ taskId: item.taskId, kind: "image-generation", status: outcome === "frozen" ? "partial" : "cancelled",
                seq: 1, generation: 1, progress: { count: 2, saved: 1, failed: [] },
                conversationId: outcome === "wrong-conversation" ? "other" : item.conversationId,
                expiresAt: Date.now() + (outcome === "expired" ? -1 : 60000),
                attempts: outcome === "frozen" ? [{ attemptId: "one", status: "settled" }] : [
                    { attemptId: "one", status: "settled", receiptConflict: outcome === "conflict" },
                    { attemptId: "two", status: outcome === "unknown" ? "unknown" : "released" }] });
        }, () => withMounted(async ctx => {
            const { ImageGallery } = await import("./ImageGallery.tsx");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            await ctx.render(<EscapeLayerProvider><ImageGallery actions={actions} /></EscapeLayerProvider>);
            expect(reads).toEqual([]);
            await ctx.actFlush(() => ctx.mustQuery('[data-ask-gallery-image="a"]').click());
            expect(reads).toEqual(outcome === "settled" || outcome === "frozen"
                ? ["/api/ai/tasks/task", "/api/ai/conversations/origin?window=60&anchor=message"] : ["/api/ai/tasks/task"]);
            if (outcome === "frozen") expect(ctx.host.textContent).toContain("结果未知，可能已计费");
            if (outcome === "expired") expect(ctx.host.textContent).toContain("任务记录已过期");
            expect(ctx.host.textContent).toContain("编辑此图");
            expect(ctx.mustQuery('[data-ask-action="image-download"]').getAttribute("href")).toContain("view=download");
            await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-detail-more"]').click());
            const labels = [...ctx.document.querySelectorAll('[role="menuitem"]')].map(el => el.textContent);
            expect(labels.includes("重新生成")).toBe(outcome === "settled");
            expect(labels.includes("仅复用提示词")).toBe(outcome === "settled");
        }));
    });
}

test("历史改图核实断网后原位只读重试，重生沿用原图任务而非衍生图任务", () => {
    const edited = { ...item, sourceId: "parent" };
    const calls: string[] = [];
    let attempts = 0;
    return withMockFetch(async (input, init) => {
        const path = requestPath(input);
        calls.push((init?.method ?? "GET") + " " + path);
        if (path.endsWith("/versions")) return okEnvelopeResponse([{ id: "parent", messageId: "parent-task", conversationId: "older", sourceId: null },
            { ...currentVersion, sourceId: "parent" }]);
        if (++attempts === 1) throw new TypeError("offline");
        return okEnvelopeResponse({ taskId: item.taskId, kind: "image-editing", status: "succeeded",
            conversationId: item.conversationId, attempts: [{ status: "settled" }] });
    }, () => withMounted(async ctx => {
        const { ImageDetail } = await import("./ImageGallery.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const compose = vi.fn();
        const render = (...ids: string[]) => ctx.render(<EscapeLayerProvider><ImageDetail part={edited} origin={edited}
            revokedImageIds={new Set(ids)} actions={{ ...actions, compose }} removed={vi.fn()} /></EscapeLayerProvider>);
        await render();
        expect(ctx.host.textContent).toContain("未能核实图片任务");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="verify-image-reuse"]').click());
        const more = () => ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-detail-more"]').click());
        await more();
        const regenerate = () => ctx.document.querySelector<HTMLElement>('[data-ask-action="image-regenerate"]');
        await ctx.actFlush(() => regenerate()!.click());
        expect(compose).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sourceId: "parent", sourceTaskId: "parent-task", edit: true }));
        await render("parent-task");
        await more();
        expect(regenerate()).toBeNull();
        expect(ctx.document.querySelector('[data-ask-action="image-reuse-prompt"]')).not.toBeNull();
        await render(item.taskId);
        expect(ctx.query('[data-ask-action="image-detail-more"]')).toBeNull();
        expect(calls.filter(call => call.includes("/tasks/"))).toEqual(["GET /api/ai/tasks/task", "GET /api/ai/tasks/task"]);
        expect(calls.every(call => call.startsWith("GET "))).toBe(true);
    }));
});
