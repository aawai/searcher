import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import {
    flushMicrotasks,
    requestPath,
    withMockFetch,
    okEnvelopeResponse,
} from "../../testing/helpers.ts";
import { clearDocumentAssetCache, getCachedDocumentAsset } from "../documents/document-attachments-api.ts";
import type { ImageResultPart } from "@shared/ai/image-studio.ts";
const appearance = vi.hoisted(() => ({
    user: { id: "owner" },
    deviceLocalAppearanceOverride: false,
    setAppearance: vi.fn(),
    settleAppearanceSync: vi.fn(),
    loadWebApps: async () => [{ id: "app", name: "site" }],
}));
vi.mock("../../app/state.tsx", () => ({ useAppState: () => appearance, useOptionalAppState: () => appearance }));
const part: ImageResultPart = {
    type: "image-result",
    imageId: "second",
    position: 2,
    assetId: "original",
    modelId: "draw",
    modelPk: "model",
    taskId: "task",
    sourceId: null,
    mimeType: "image/png",
    bytes: 350,
    size: "1024x1024",
    providerName: "paint",
    prompt: "river",
};
// UI primitives require the DOM installed by withMounted before importing.
async function wallpaperAction() {
    const { useApplyImageAsWallpaper } = await import("./ImageSave.tsx");
    return function WallpaperAction({ apply }: {
        apply: (handler: ReturnType<typeof useApplyImageAsWallpaper>) => void;
    }) {
        const handler = useApplyImageAsWallpaper();
        apply(handler);
        return null;
    };
}
type ApplyWallpaper = ReturnType<typeof import("./ImageSave.tsx").useApplyImageAsWallpaper>;

test("device-only wallpaper applies the original without uploading it", async () => {
    appearance.deviceLocalAppearanceOverride = true;
    const writes: string[] = [];
    try {
        await withMockFetch(async (url, init) => {
            if (init?.method === "POST") writes.push(requestPath(url));
            return new Response("sample", { headers: { "Content-Type": "image/png" } });
        }, () => withMounted(async (ctx) => {
            const WallpaperAction = await wallpaperAction();
            let apply!: ApplyWallpaper;
            await ctx.render(<WallpaperAction apply={(handler) => { apply = handler; }} />);
            await ctx.actFlush(() => apply(part.imageId, part.bytes));
            expect(writes).toEqual([]);
            expect(appearance.setAppearance).toHaveBeenLastCalledWith({
                wallpaper: "data:image/png;base64,c2FtcGxl",
            });
        }));
    } finally {
        appearance.deviceLocalAppearanceOverride = false;
    }
});

test.each(["成功", "断网", "会话失效", "回收站", "丢失删除回执"])("关闭另存时正在上传：清理%s，只允许原账户移除此次附件，不写正文", async (scenario) => {
    const uploaded = Promise.withResolvers<Response>();
    const attached = new Set(["old"]);
    let offline = scenario === "断网" || scenario === "回收站";
    const missing = () => Response.json({ status: false, message: "不可用" }, { status: 404 });
    const lists: (string | null)[] = [];
    const owners: (string | null)[] = [];
    const changes: string[] = [];
    const done = vi.fn();
    try {
        await withMockFetch(async (input, init) => {
            const url = requestPath(input);
            if (url.startsWith("/api/documents?")) return okEnvelopeResponse({ items: [{ id: "doc", displayTitle: "Notes" }], nextCursor: null });
            if (url.includes("/images/")) return new Response("photo", { headers: { "Content-Type": "image/jpeg" } });
            if (!init?.method || init.method === "GET") {
                if (url.endsWith("/assets")) {
                    lists.push(new Headers(init?.headers).get("X-Expected-User-Id"));
                    if (offline) return missing();
                    return okEnvelopeResponse({ items: [...attached].map(assetId => ({ documentId: "doc", assetId })) });
                }
                return okEnvelopeResponse({ body: "original", version: 2 });
            }
            changes.push(init.method + " " + url);
            if (init.method === "POST") {
                attached.add("new");
                return uploaded.promise;
            }
            if (init.method === "DELETE") {
                owners.push(new Headers(init.headers).get("X-Expected-User-Id"));
                if (offline && scenario === "回收站") return missing();
                if (offline) throw new TypeError("offline");
                if (!attached.delete(url.split("/").at(-1)!)) return missing();
                if (scenario === "丢失删除回执") throw new TypeError("receipt lost");
            }
            return okEnvelopeResponse({ retained: false });
        }, () => withMounted(async ctx => {
            const { ImageSave } = await import("./ImageSave.tsx");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            await ctx.render(<EscapeLayerProvider><ImageSave kind="document" part={part} done={done} /></EscapeLayerProvider>);
            await ctx.actFlush(() => ctx.mustQuery('[aria-label="保存到"]').click());
            const note = Array.from(ctx.document.querySelectorAll<HTMLElement>('[role="option"]')).find(el => el.textContent === "Notes");
            await ctx.actFlush(() => note!.click());
            await ctx.actFlush(() => { ctx.mustQuery("img").dispatchEvent(new Event("load")); });
            await ctx.actFlush(async () => { ctx.mustQuery("[data-agent-confirm]").click(); await flushMicrotasks(36); });
            expect(attached.has("new")).toBe(true);
            const { ImageSaveCleanupNotice } = await import("./ImageSaveCleanupNotice.tsx");
            if (scenario === "会话失效") {
                clearDocumentAssetCache();
                appearance.user.id = "other";
            }
            await ctx.render(<ImageSaveCleanupNotice />);
            await ctx.actFlush(async () => {
                uploaded.resolve(okEnvelopeResponse({ documentId: "doc", assetId: "new" }));
                await flushMicrotasks(20);
            });
            const upload = "POST /api/documents/doc/assets";
            const remove = "DELETE /api/documents/doc/assets/new";
            expect(changes).toEqual(scenario === "会话失效" ? [upload] : [upload, remove]);
            if (scenario !== "成功") {
                expect(attached.has("new")).toBe(scenario !== "丢失删除回执");
                if (offline || scenario === "丢失删除回执") expect(ctx.host.textContent).toContain("重试清理");
                appearance.user.id = "other";
                await ctx.render(<ImageSaveCleanupNotice />);
                expect(ctx.host.textContent).not.toContain("重试清理");
                await ctx.render(<div />);
                appearance.user.id = "owner";
                await ctx.render(<ImageSaveCleanupNotice />);
                const retry = () => ctx.mustQuery<HTMLButtonElement>("button").click();
                if (offline) {
                    await ctx.actFlush(retry);
                    expect(ctx.host.textContent).toContain("重试清理");
                    offline = false;
                }
                await ctx.actFlush(retry);
                expect(changes).toEqual(scenario === "会话失效" ? [upload, remove] : scenario === "丢失删除回执"
                    ? [upload, remove, remove] : [upload, remove, remove, remove]);
            }
            expect(owners).toEqual(changes.slice(1).map(() => "owner"));
            expect(lists).toEqual(scenario === "回收站" ? ["owner", "owner"] : scenario === "丢失删除回执" ? ["owner"] : []);
            expect(getCachedDocumentAsset("doc", "new")).toBeUndefined();
            expect(ctx.host.textContent).not.toContain("重试清理");
            expect([...attached]).toEqual(["old"]);
            expect(done).not.toHaveBeenCalled();
        }));
    } finally {
        appearance.user.id = "owner";
        clearDocumentAssetCache();
    }
});

test("save previews do not mutate targets, confirmation copies the selected original or its icon derivative", async () => {
    const reads: string[] = [];
    const changes: { url: string; body: unknown }[] = [];
    try {
        await withMockFetch(
            async (input, init) => {
                const url =
                    typeof input === "string"
                        ? input
                        : input instanceof URL
                          ? input.href
                          : input.url;
                if (init?.method && init.method !== "GET") {
                    changes.push({
                        url,
                        body:
                            typeof init.body === "string"
                                ? JSON.parse(init.body)
                                : init.body,
                    });
                    if (url.endsWith("/assets"))
                        return okEnvelopeResponse({
                            documentId: "doc",
                            assetId: "copied",
                        });
                    if (url === "/api/webapp-icons/upload")
                        return okEnvelopeResponse({ id: "icon-copy" });
                    if (url === "/api/wallpaper")
                        return okEnvelopeResponse({
                            url: "/api/wallpaper/copy",
                        });
                    return okEnvelopeResponse({});
                }
                if (url.startsWith("/api/documents?"))
                    return okEnvelopeResponse({
                        items: [{ id: "doc", displayTitle: "Journal" }],
                        nextCursor: null,
                    });
                if (url === "/api/documents/doc")
                    return okEnvelopeResponse({
                        body: "previous text",
                        version: 8,
                    });
                if (url === "/api/ai/spaces")
                    return okEnvelopeResponse([
                        { id: "space", name: "Project" },
                    ]);
                reads.push(url);
                return new Response("sample", {
                    headers: {
                        "Content-Type": url.endsWith("icon")
                            ? "image/webp"
                            : "image/png",
                    },
                });
            },
            () =>
                withMounted(async (ctx) => {
                    const { ImageSave } = await import("./ImageSave.tsx");
                    const WallpaperAction = await wallpaperAction();
                    const { EscapeLayerProvider } = await import(
                        "../../components/ui/escape-layer-stack.tsx"
                    );
                    let wallpaper!: ApplyWallpaper;
                    await ctx.render(<WallpaperAction apply={(handler) => { wallpaper = handler; }} />);
                    await expect(wallpaper(part.imageId, 6 * 1024 ** 2)).rejects.toThrow("5 MiB");
                    expect(changes).toEqual([]);
                    expect(reads).toEqual([]);
                    let saved = 0;
                    const labels: Record<string, string> = {
                        doc: "Journal",
                        app: "site",
                        space: "Project",
                    };
                    for (const [kind, id] of [
                        ["document", "doc"],
                        ["icon", "app"],
                        ["source", "space"],
                    ] as const) {
                        const before = changes.length;
                        await ctx.render(
                            <EscapeLayerProvider>
                                <ImageSave
                                    key={kind}
                                    kind={kind}
                                    part={part}
                                    done={() => {
                                        saved++;
                                    }}
                                />
                            </EscapeLayerProvider>,
                        );
                        const choose = async (ariaLabel: string, value: string) => {
                            const trigger = ctx.mustQuery<HTMLButtonElement>(
                                `[aria-label="${ariaLabel}"]`,
                            );
                            await ctx.actFlush(async () => {
                                trigger.click();
                                await flushMicrotasks(8);
                            });
                            const option = Array.from(
                                ctx.document.querySelectorAll<HTMLElement>('[role="option"]'),
                            ).find((el) => el.textContent?.includes(labels[value] ?? value));
                            expect(option).toBeTruthy();
                            await ctx.actFlush(async () => {
                                option!.click();
                                await flushMicrotasks(8);
                            });
                        };
                        if (kind === "icon") {
                            await ctx.actFlush(() => { ctx.mustQuery("img").dispatchEvent(new Event("error")); });
                            expect(ctx.mustQuery<HTMLButtonElement>("button[data-agent-confirm]").disabled).toBe(true);
                            await ctx.actFlush(() => ctx.mustQuery("[role=alert] button").click());
                        }
                        await choose("保存到", id);
                        await ctx.actFlush(() => { ctx.mustQuery("img").dispatchEvent(new Event("load")); });
                        expect(changes).toHaveLength(before);
                        const apply = ctx.host.querySelector<HTMLButtonElement>(
                            "button[data-agent-confirm]",
                        )!;
                        expect(apply.disabled).toBe(false);
                        await ctx.actFlush(async () => {
                            apply.click();
                            await flushMicrotasks(36);
                        }, 15);
                        expect(
                            ctx.host.querySelector("[role=alert]")?.textContent,
                        ).toBeUndefined();
                    }
                    expect(saved).toBe(3);
                    await ctx.render(<WallpaperAction apply={(handler) => { wallpaper = handler; }} />);
                    await wallpaper(part.imageId, 5 * 1024 ** 2);
                    expect(appearance.settleAppearanceSync).toHaveBeenCalledOnce();
                }),
        );
        expect(reads).toEqual(
            ["original", "icon", "original"].map(
                (v) => "/api/ai/images/second/file?view=" + v,
            ),
        );
        expect(
            changes.find((x) => x.url === "/api/documents/doc")?.body,
        ).toMatchObject({
            version: 8,
            body: "previous text\n\n![图片](asset://copied)\n",
        });
        expect(changes.find((x) => x.url === "/api/webapps/app")?.body).toEqual(
            { iconAssetId: "icon-copy", iconSource: "upload" },
        );
        expect(appearance.setAppearance).toHaveBeenCalledWith({
            wallpaper: "/api/wallpaper/copy",
        });
        expect(changes.find((x) => x.url.endsWith("/source"))).toEqual({
            url: "/api/ai/images/second/source",
            body: { confirmed: true, spaceId: "space", title: "river" },
        });
    } finally {
        clearDocumentAssetCache();
    }
});
