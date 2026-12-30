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
vi.mock("../../app/state.tsx", () => ({ useAppState: () => appearance }));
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
test("device-only wallpaper applies the original without uploading it", async () => {
    appearance.deviceLocalAppearanceOverride = true;
    const writes: string[] = [];
    try {
        await withMockFetch(async (url, init) => {
            if (init?.method === "POST") writes.push(requestPath(url));
            return new Response("sample", { headers: { "Content-Type": "image/png" } });
        }, () => withMounted(async (ctx) => {
            // UI primitives need the DOM installed by withMounted.
            const { ImageSave } = await import("./ImageSave.tsx");
            const done = vi.fn();
            await ctx.render(<ImageSave part={part} done={done} />);
            const preview = ctx.mustQuery("img");
            await ctx.actFlush(() => { preview.dispatchEvent(new Event("error")); });
            expect(ctx.mustQuery<HTMLButtonElement>("button[data-agent-confirm]").disabled).toBe(true);
            await ctx.actFlush(() => ctx.mustQuery("[role=alert] button").click());
            await ctx.actFlush(() => { ctx.mustQuery("img").dispatchEvent(new Event("load")); });
            await ctx.actFlush(async () => {
                ctx.host.querySelector<HTMLButtonElement>("button[data-agent-confirm]")!.click();
                await flushMicrotasks(36);
            });
            expect(writes).toEqual([]);
            expect(appearance.setAppearance).toHaveBeenLastCalledWith({
                wallpaper: "data:image/png;base64,c2FtcGxl",
            });
            expect(done).toHaveBeenCalledOnce();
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
                    for (const size of [5, 6]) {
                        await ctx.render(
                            <ImageSave part={{ ...part, bytes: size * 1024 * 1024 }} done={vi.fn()} />,
                        );
                        await ctx.actFlush(() => { ctx.mustQuery("img").dispatchEvent(new Event("load")); });
                        const apply = ctx.host.querySelector<HTMLButtonElement>("button[data-agent-confirm]")!;
                        expect(apply.disabled).toBe(size === 6);
                        if (size === 6) {
                            expect(ctx.host.textContent).toContain("5 MiB");
                            apply.click();
                        }
                    }
                    expect(changes).toEqual([]);
                    expect(reads).toEqual([]);
                    let saved = 0;
                    for (const [kind, id] of [
                        ["document", "doc"],
                        ["icon", "app"],
                        ["wallpaper", ""],
                        ["source", "space"],
                    ]) {
                        const before = changes.length;
                        await ctx.render(
                            <ImageSave
                                key={kind}
                                part={part}
                                done={() => {
                                    saved++;
                                }}
                            />,
                        );
                        const choose = async (index: number, value: string) => {
                            await ctx.actFlush(async () => {
                                const select =
                                    ctx.host.querySelectorAll("select")[index];
                                select.value = value;
                                select.dispatchEvent(
                                    new Event("change", { bubbles: true }),
                                );
                                await flushMicrotasks(8);
                            });
                        };
                        await choose(0, kind);
                        if (id) await choose(1, id);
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
                    expect(saved).toBe(4);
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
        expect(changes.at(-1)).toEqual({
            url: "/api/ai/images/second/source",
            body: { confirmed: true, spaceId: "space", title: "river" },
        });
    } finally {
        clearDocumentAssetCache();
    }
});
