import { expect, test } from "vitest";
import { withMounted } from "../../testing/react.ts";
import {
    requestPath,
    withMockFetch,
    okEnvelopeResponse,
    flushMicrotasks,
} from "../../testing/helpers.ts";

test("image suggestion is review-only until explicit submission, and edits replace the suggested prompt", async () => {
    const bodies: string[] = [];
    await withMockFetch(
        async (_input, init) => {
            if (init?.method === "POST") {
                bodies.push(typeof init.body === "string" ? init.body : "");
                return okEnvelopeResponse({
                    taskId: "task",
                    status: "succeeded",
                    attempts: [],
                    progress: { saved: 1 },
                });
            }
            return okEnvelopeResponse([
                {
                    edit: false,
                    preferred: true,
                    scope: "system",
                    modelPk: "shared-draw",
                    providerName: "Art",
                    origin: "https://draw.example",
                    modelId: "draw-1",
                    configurationId: "auth-shared",
                    sizes: ["1024x1024"],
                },
                {
                    edit: false,
                    preferred: false,
                    scope: "user",
                    modelPk: "draw",
                    providerName: "Art",
                    origin: "https://draw.example",
                    modelId: "draw-1",
                    configurationId: "auth-2",
                    sizes: ["1024x1024"],
                },
            ]);
        },
        () =>
            withMounted(async (ctx) => {
                const { ImageStudio, ImageMessage } =
                    await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const { createAgent } = await import("@ui-sdk/react/agent");
                const agent = createAgent();
                await ctx.render(
                    <EscapeLayerProvider>
                        <ImageStudio
                            conversation={null}
                            historyEnabled
                            onOpen={() => {}}
                        />
                        <ImageMessage
                            part={{
                                type: "image-proposal",
                                prompt: "idea",
                                edit: false,
                                count: 1,
                            }}
                        />
                    </EscapeLayerProvider>,
                );
                const click = async (text: string) => {
                    await ctx.actFlush(async () => {
                        const button = [
                            ...ctx.document.querySelectorAll("button"),
                        ].find((el) => el.textContent?.includes(text));
                        expect(button).toBeTruthy();
                        button!.click();
                        await flushMicrotasks(8);
                    });
                };
                expect(
                    agent
                        .snapshot()
                        .some((item) => item.label === "审阅并确认"),
                ).toBe(true);
                await click("审阅并确认");
                const model = ctx.document.querySelector<HTMLElement>('[data-ask-field="image-model"]')!;
                const label = "Art · draw-1（https://draw.example）";
                expect(model.textContent).toContain(`共享 · ${label}`);
                expect(ctx.document.body.textContent).toContain(`目标：共享 · ${label}`);
                await ctx.actFlush(() => model.click());
                const personal = [...ctx.document.querySelectorAll<HTMLElement>('[role="option"]')]
                    .find((option) => option.textContent?.includes(`个人 · ${label}`));
                expect(personal).toBeDefined();
                await ctx.actFlush(() => personal!.click());
                expect(ctx.document.body.textContent).toContain(`目标：个人 · ${label}`);
                expect(bodies).toEqual([]);
                const prompt = ctx.document.querySelector("textarea")!;
                expect(prompt.value).toBe("idea");
                await ctx.actFlush(() => {
                    Object.getOwnPropertyDescriptor(
                        Object.getPrototypeOf(prompt),
                        "value",
                    )!.set!.call(prompt, "revised");
                    prompt.dispatchEvent(new Event("input", { bubbles: true }));
                });
                expect(bodies).toEqual([]);
                await click("生成 1 张");
                expect(bodies).toHaveLength(1);
                expect(JSON.parse(bodies[0])).toMatchObject({
                    kind: "image-generation",
                    requestKey: expect.any(String),
                    payload: {
                        prompt: "revised",
                        count: 1,
                        sourceId: null,
                        configurationId: "auth-2",
                        modelPk: "draw",
                    },
                });
            }),
    );
});

test("gallery directs attachment regeneration to its original conversation", async () => {
    const opened: string[][] = [];
    const item = { imageId: "result", sourceId: "attachment:local", conversationId: "origin",
        messageId: "message", position: 1, prompt: "sky", mimeType: "image/png", bytes: 20 };
    const cursors: (string | null)[] = [];
    await withMockFetch(async (input) => {
        if (!requestPath(input).includes("/images?")) return okEnvelopeResponse([]);
        const cursor = new URL(requestPath(input), "https://example.com").searchParams.get("cursor");
        cursors.push(cursor);
        if (cursors.length === 2) throw new Error("offline");
        return okEnvelopeResponse({
            items: [cursor ? { ...item, imageId: "next", position: 2 } : item],
            total: 2, bytes: 40, next: cursor ? null : "continue",
        });
    }, () =>
        withMounted(async (ctx) => {
            // Load the UI primitives after withMounted installs the DOM.
            const { ImageStudio } = await import("./ImageStudio.tsx");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            const { createAgent } = await import("@ui-sdk/react/agent");
            const agent = createAgent();
            await ctx.render(
                <EscapeLayerProvider>
                    <ImageStudio conversation={null} historyEnabled
                        onOpen={(id, message) => opened.push([id, message])} />
                </EscapeLayerProvider>,
            );
            for (const text of ["图库", "加载更多", "加载更多", "第 1 张", "回原对话重新生成"]) {
                await ctx.actFlush(async () => {
                    const button = [...ctx.document.querySelectorAll("button")]
                        .find((el) => el.textContent?.includes(text));
                    expect(button).toBeTruthy();
                    if (text === "第 1 张") {
                        expect(cursors).toEqual([null, "continue", "continue"]);
                        expect(ctx.document.body.textContent?.match(/第 \d 张/g)).toEqual(["第 1 张", "第 2 张"]);
                    }
                    if (text === "回原对话重新生成")
                        expect(agent.snapshot().some((entry) => entry.label === text)).toBe(true);
                    button!.click();
                    await flushMicrotasks(8);
                });
            }
            expect(opened).toEqual([["origin", "message"]]);
        }),
    );
});

test("仅支持编辑的图片工作台直接要求参考图，更新用途后刷新编辑目标，不请求生成", async () => {
    const paths: string[] = [];
    let preferred = "initial";
    await withMockFetch(async (url, init) => {
        const path = requestPath(url);
        paths.push((init?.method ?? "GET") + " " + path);
        if (path === "/api/ai/sources") return okEnvelopeResponse([]);
        return okEnvelopeResponse([{
            edit: true, preferred: true, modelPk: preferred, providerName: "Art", origin: "https://art.example",
            modelId: preferred, configurationId: "test-config", sizes: ["1024x1024"],
        }]);
    }, () => withMounted(async (ctx) => {
        const { ImageStudio } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const { notifyAiModelsChanged } = await import("../omnibox/useAiModels.ts");
        await ctx.render(<EscapeLayerProvider><ImageStudio entry="edit" conversation={null} historyEnabled onOpen={() => {}} /></EscapeLayerProvider>);
        const trigger = ctx.mustQuery('[data-ask-action="image-create"]');
        expect(trigger.textContent).toBe("编辑图片");
        await ctx.actFlush(() => trigger.click());
        expect(ctx.document.body.textContent).toContain("从图库选择");
        expect(ctx.document.body.textContent).toContain("initial");
        preferred = "replacement";
        await ctx.actFlush(notifyAiModelsChanged);
        expect(ctx.document.body.textContent).toContain("replacement");
        expect(paths.every((path) => path === "GET /api/ai/sources" || path === "GET /api/ai/images/targets?edit=true")).toBe(true);
    }));
});
