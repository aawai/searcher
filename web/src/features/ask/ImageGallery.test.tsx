import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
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
            expect(ctx.mustQuery("img").getAttribute("src")).toContain("view=grid");
            expect(parseFloat(ctx.mustQuery("img").style.aspectRatio)).toBe(1.5);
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
        if (path.endsWith("/versions")) return okEnvelopeResponse([]);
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
