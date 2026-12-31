import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import {
    flushMicrotasks,
    requestPath,
    withMockFetch,
    okEnvelopeResponse,
} from "../../testing/helpers.ts";
import { clearDocumentAssetCache } from "../documents/document-attachments-api.ts";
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
