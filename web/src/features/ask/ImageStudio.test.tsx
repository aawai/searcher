import type { AskSession } from "./useAskSession.ts";
import { expect, test, vi } from "vitest";
import { withMounted, type MountedDomContext } from "../../testing/react.ts";
import {
    requestPath,
    withMockFetch,
    okEnvelopeResponse,
    flushMicrotasks,
} from "../../testing/helpers.ts";

async function choose(ctx: MountedDomContext, name: string, label: string) {
    const field = name === "张数" ? '[data-ask-action="image-count"]' : '[data-ask-field="image-model"]';
    await ctx.actFlush(() => ctx.mustQuery(field).click());
    const option = [...ctx.document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
        .find((el) => el.textContent?.includes(label));
    expect(option).toBeDefined();
    await ctx.actFlush(() => option!.click());
}

test("closing an inline image command returns to the composer even while its tools trigger is mounted", () =>
    withMockFetch(
        async () => okEnvelopeResponse([]),
        () =>
            withMounted(async (ctx) => {
                const { ImageStudio } = await import("./ImageStudio.tsx");
                const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const render = (open: boolean) =>
                    ctx.render(
                        <EscapeLayerProvider><ImageInteractionProvider>
                            <textarea data-editor="chat" />
                            <button type="button" data-tools="image">
                                生成图片
                            </button>
                            <ImageStudio
                                inline
                                historyEnabled
                                conversation={null}
                                onOpen={() => {}}
                                command={
                                    open
                                        ? { id: "tool", kind: "generate" }
                                        : undefined
                                }
                                onReturn={() =>
                                    ctx
                                        .mustQuery('[data-editor="chat"]')
                                        .focus()
                                }
                            />
                        </ImageInteractionProvider></EscapeLayerProvider>,
                    );
                await render(false);
                ctx.mustQuery('[data-tools="image"]').focus();
                await render(true);
                const prompt = ctx.mustQuery<HTMLTextAreaElement>(
                    ".image-studio-card textarea",
                );
                expect(ctx.document.activeElement).toBe(prompt);
                await ctx.actFlush(() => {
                    ctx.keyDown(prompt, "Escape");
                });
                expect(ctx.query(".image-studio-card")).toBeNull();
                expect(ctx.document.activeElement).toBe(
                    ctx.mustQuery('[data-editor="chat"]'),
                );
            }),
    ));

test("reviewing a suggestion preserves the model source and replaces the suggested prompt", async () => {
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
                const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const { createAgent } = await import("@ui-sdk/react/agent");
                const agent = createAgent();
                await ctx.render(
                    <EscapeLayerProvider><ImageInteractionProvider>
                        <ImageStudio
                            conversation={null}
                            historyEnabled
                            onOpen={() => {}}
                        />
                        <ImageMessage
                            proposalId="answer:0"
                            part={{
                                type: "image-proposal",
                                prompt: "idea",
                                edit: false,
                                count: 1,
                            }}
                        />
                    </ImageInteractionProvider></EscapeLayerProvider>,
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
                        .some((item) => item.label === "修改参数"),
                ).toBe(true);
                await click("修改参数");
                const model = ctx.document.querySelector<HTMLElement>('[data-ask-field="image-model"]')!;
                const label = "draw-1 · Art";
                expect(model.textContent).toContain(label + "（共享）");
                expect(ctx.document.body.textContent).not.toContain("https://draw.example");
                await choose(ctx, "服务商与模型", label + "（个人）");
                expect(model.textContent).toContain(label + "（个人）");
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
    const item = {
        imageId: "result", taskId: "message",
        createdAt: Date.now(),
        size: "auto",
        sourceId: "attachment:local",
        conversationId: "origin",
        messageId: "message",
        position: 1,
        prompt: "sky",
        mimeType: "image/png",
        bytes: 20,
    };
    const cursors: (string | null)[] = [];
    await withMockFetch(
        async (input) => {
            if (requestPath(input) === "/api/ai/images/result/versions") return okEnvelopeResponse([{
                id: item.imageId, messageId: item.messageId, conversationId: item.conversationId,
                createdAt: item.createdAt, sourceId: item.sourceId,
            }]);
            if (requestPath(input) === "/api/ai/tasks/message") return okEnvelopeResponse({ taskId: "message", kind: "image-editing",
                conversationId: "origin", status: "succeeded", attempts: [{ status: "settled" }] });
            if (!requestPath(input).includes("/images?"))
                return okEnvelopeResponse([]);
            const cursor = new URL(
                requestPath(input),
                "https://example.com",
            ).searchParams.get("cursor");
            cursors.push(cursor);
            if (cursors.length === 2) throw new Error("offline");
            return okEnvelopeResponse({
                items: [
                    cursor ? { ...item, imageId: "next", position: 2 } : item,
                ],
                total: 2,
                bytes: 40,
                next: cursor ? null : "continue",
            });
        },
        () =>
            withMounted(async (ctx) => {
                // Load the UI primitives after withMounted installs the DOM.
                const { ImageStudio } = await import("./ImageStudio.tsx");
                const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const { createAgent } = await import("@ui-sdk/react/agent");
                const agent = createAgent();
                await ctx.render(
                    <EscapeLayerProvider><ImageInteractionProvider>
                        <ImageStudio
                            conversation={null}
                            historyEnabled
                            onOpen={(id, message) => opened.push([id, message])}
                        />
                    </ImageInteractionProvider></EscapeLayerProvider>,
                );
                for (const text of [
                    "图库",
                    "加载更多",
                    "加载更多",
                    "选图",
                    "回原对话重新生成",
                ]) {
                    await ctx.actFlush(async () => {
                        const button = text === "选图" ? ctx.mustQuery('img[alt="sky"]').closest("button") :
                            text === "回原对话重新生成" ? ctx.mustQuery('[data-ask-action="image-origin"]') :
                            [...ctx.document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find((el) => el.textContent?.includes(text));
                        expect(button).toBeTruthy();
                        if (text === "选图") {
                            expect(cursors).toEqual([
                                null,
                                "continue",
                                "continue",
                            ]);
                            expect(ctx.document.querySelectorAll('img[alt="sky"]')).toHaveLength(2);
                        }
                        if (text === "回原对话重新生成") {
                            expect(button?.textContent).toBe(text);
                            expect(
                                agent
                                    .snapshot()
                                    .some((entry) => entry.label === "更多图片操作"),
                            ).toBe(true);
                        }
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
    await withMockFetch(
        async (url, init) => {
            const path = requestPath(url);
            paths.push((init?.method ?? "GET") + " " + path);
            if (path === "/api/ai/sources") return okEnvelopeResponse([]);
            return okEnvelopeResponse([
                {
                    edit: true,
                    preferred: true,
                    modelPk: preferred,
                    providerName: "Art",
                    origin: "https://art.example",
                    modelId: preferred,
                    configurationId: "test-config",
                    sizes: ["1024x1024"],
                },
            ]);
        },
        () =>
            withMounted(async (ctx) => {
                const { ImageStudio } = await import("./ImageStudio.tsx");
                const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const { notifyAiModelsChanged } =
                    await import("../omnibox/useAiModels.ts");
                await ctx.render(
                    <EscapeLayerProvider><ImageInteractionProvider>
                        <ImageStudio
                            entry="edit"
                            conversation={null}
                            historyEnabled
                            onOpen={() => {}}
                        />
                    </ImageInteractionProvider></EscapeLayerProvider>,
                );
                const trigger = ctx.mustQuery(
                    '[data-ask-action="image-create"]',
                );
                expect(trigger.textContent).toBe("编辑图片");
                await ctx.actFlush(() => trigger.click());
                expect(ctx.document.body.textContent).toContain("从图库选择");
                expect(ctx.document.body.textContent).toContain("initial");
                preferred = "replacement";
                await ctx.actFlush(notifyAiModelsChanged);
                expect(ctx.document.body.textContent).toContain("replacement");
                expect(
                    paths.every(
                        (path) =>
                            path === "GET /api/ai/sources" ||
                            path === "GET /api/ai/images/targets?edit=true",
                    ),
                ).toBe(true);
            }),
    );
});

const imageTarget = {
    scope: "user" as const,
    modelPk: "drawing",
    providerName: "Art",
    origin: "https://art.example",
    modelId: "brush",
    configurationId: "config",
    sizes: ["1024x1024", "1536x1024", "1024x1536", "auto", "1:1", "16:9", "9:16", "4:3", "3:4"],
    supportsCustomSize: true,
    preferred: false,
    edit: false,
};

for (const source of ["upload", "proposal"] as const) {
    test(
        "a failed image submission keeps its draft and proposal scoped: " + source,
        async () => {
            const { bindApiAccount } = await import("../../lib/api.ts");
            const { makeAiMessage, setInputValue } =
                await import("./test-helpers.ts");
            bindApiAccount("owner");
            const requests: RequestInit[] = [];
            const upload = source === "upload";
            let uploads = 0;
            await withMockFetch(
                async (input, init) => {
                    const path = requestPath(input);
                    if (path.includes("/targets"))
                        return okEnvelopeResponse([
                            { ...imageTarget, edit: upload },
                        ]);
                    if (init?.method !== "POST") return okEnvelopeResponse([]);
                    if (path === "/api/ai/images/references") {
                        uploads++;
                        return okEnvelopeResponse({
                            sourceId: "attachment:saved" + uploads,
                            conversationId: "created" + uploads,
                        });
                    }
                    expect(path).toBe("/api/ai/tasks");
                    requests.push(init);
                    return Response.json(
                        { status: false, message: "提交失败" },
                        { status: 503 },
                    );
                },
                () =>
                    withMounted(async (ctx) => {
                        const { SessionImages } =
                            await import("./AskComposerTools.tsx");
                        const { AnswerEvidence } =
                            await import("./AnswerActions.tsx");
                        const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                            await import("../../components/ui/escape-layer-stack.tsx");
                        const { useImageWorkspace } = await import("./useImageWorkspace.ts");
                        function Session({ session, identity }: { session: AskSession; identity: string }) {
                            session.studio = useImageWorkspace(identity);
                            return <SessionImages session={session} entry={upload ? "edit" : "generate"} onReturn={() => {}} />;
                        }
                        const render = (
                            identity: string,
                            command = false,
                            historyEnabled = true,
                        ) => {
                            const session = {
                                editor: {
                                    draft: {
                                        identity: identity + historyEnabled,
                                        imageDraftIdentity: identity,
                                    },
                                },
                                view: {}, tasks: { tasks: [], revokedImageIds: new Set(), recoveringImageIds: new Set(), cancellingIds: new Set() },
                        feedback: { messages: {} }, messages: [],
                                conversation: null,
                                historyEnabled,
                                image: command
                                    ? { id: identity, kind: "generate" }
                                    : undefined,
                                clearImage: vi.fn(),
                                open: vi.fn(),
                            } as unknown as AskSession;
                            return ctx.render(
                                <EscapeLayerProvider><ImageInteractionProvider>
                                    <Session session={session} identity={identity} />
                                    {!upload &&
                                        ["first", "second"].map((id) => (
                                            <AnswerEvidence
                                                key={id}
                                                message={makeAiMessage({
                                                    id,
                                                    role: "assistant",
                                                    parts: [0, 1].map(() => ({
                                                        type: "image-proposal" as const,
                                                        prompt: "same",
                                                        edit: false,
                                                        count: 1,
                                                    })),
                                                })}
                                            />
                                        ))}
                                </ImageInteractionProvider></EscapeLayerProvider>,
                            );
                        };
                        const preview = vi
                            .spyOn(URL, "createObjectURL")
                            .mockReturnValue("blob:local");
                        try {
                            await render("a", upload);
                            if (!upload)
                                await ctx.actFlush(() =>
                                    ctx
                                        .mustQuery(
                                            '[data-ask-action="image-review"]',
                                        )
                                        .click(),
                                );
                            await ctx.actFlush(() => {
                                setInputValue(
                                    ctx.mustQuery<HTMLTextAreaElement>(
                                        "textarea",
                                    ),
                                    "changed",
                                    ctx.env.win,
                                );
                                if (!upload) return;
                                const input =
                                    ctx.mustQuery('input[type="file"]');
                                Object.defineProperty(input, "files", {
                                    value: [
                                        new File(["image"], "local.png", {
                                            type: "image/png",
                                        }),
                                    ],
                                });
                                input.dispatchEvent(
                                    new Event("change", { bubbles: true }),
                                );
                            });
                            if (upload)
                                await ctx.actFlush(() => {
                                    ctx.mustQuery(
                                        ".image-studio-proof",
                                    ).dispatchEvent(new Event("load"));
                                });
                            await ctx.actFlush(() =>
                                ctx
                                    .mustQuery(
                                        '[data-ask-action="image-submit"]',
                                    )
                                    .click(),
                            );
                            const editor = ctx.mustQuery("textarea");
                            await render("a");
                            expect(
                                ctx.mustQuery<HTMLTextAreaElement>("textarea")
                                    .value,
                            ).toBe("changed");
                            expect(ctx.mustQuery("textarea")).toBe(editor);
                            if (upload) {
                                const first = JSON.parse(
                                    String(requests[0].body),
                                );
                                expect(first.payload.sourceId).toBe(
                                    "attachment:saved1",
                                );
                                await render("a", false, false);
                                expect(requests[0].signal?.aborted).toBe(true);
                                expect(
                                    ctx.mustQuery<HTMLTextAreaElement>(
                                        "textarea",
                                    ).value,
                                ).toBe("changed");
                                expect(
                                    ctx
                                        .mustQuery(".image-studio-proof")
                                        .getAttribute("src"),
                                ).toBe("blob:local");
                                expect(ctx.query('[data-ask-action="image-submit"]')).toBeNull();
                                expect(requests).toHaveLength(1);
                                await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-new-intent"]').click());
                                await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-submit"]').click());
                                const second = JSON.parse(
                                    String(requests[1].body),
                                );
                                expect(second.payload).toMatchObject({
                                    historyEnabled: false,
                                    sourceId: "attachment:saved2",
                                    conversationId: "created2",
                                });
                                expect(second.requestKey).not.toBe(
                                    first.requestKey,
                                );
                                await render("b");
                                expect(requests[1].signal?.aborted).toBe(true);
                            } else {
                                const dismiss = [
                                    ...ctx.document.querySelectorAll<HTMLButtonElement>(
                                        '[data-ask-action="image-dismiss"]',
                                    ),
                                ];
                                for (const other of [1, 2]) {
                                    await ctx.actFlush(() =>
                                        dismiss[other].click(),
                                    );
                                    expect(ctx.mustQuery("textarea")).toBe(editor);
                                }
                                await ctx.actFlush(() => dismiss[0].click());
                                expect(ctx.mustQuery("textarea")).toBe(editor);
                                await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-close"]').click());
                                await render("b");
                            }
                            expect(ctx.query("textarea")).toBeNull();
                            expect(requests[0].signal?.aborted).toBe(true);
                            expect(requests).toHaveLength(upload ? 2 : 1);
                            if (upload) {
                                await render("b", true);
                                expect(
                                    ctx.mustQuery<HTMLTextAreaElement>(
                                        "textarea",
                                    ).value,
                                ).toBe("");
                                expect(
                                    ctx.query(".image-studio-proof"),
                                ).toBeNull();
                                await render("c");
                                expect(ctx.query("textarea")).toBeNull();
                            }
                        } finally {
                            preview.mockRestore();
                        }
                    }),
            ).finally(() => bindApiAccount(null));
        },
    );
}

test("inline image submission sends the selected count once even on a double click", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const requests: RequestInit[] = [];
    await withMockFetch(
        async (input, init) => {
            if (requestPath(input).includes("/targets"))
                return okEnvelopeResponse([imageTarget]);
            expect(requestPath(input)).toBe("/api/ai/tasks");
            requests.push(init!);
            return okEnvelopeResponse({
                taskId: "task",
                status: "succeeded",
                attempts: [],
                progress: { saved: 2 },
            });
        },
        () =>
            withMounted(async (ctx) => {
                const { ImageStudio } = await import("./ImageStudio.tsx");
                const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const submitted = vi.fn();
                const renderCard = (prompt: string) =>
                    ctx.render(
                        <EscapeLayerProvider><ImageInteractionProvider>
                            <form>
                                <ImageStudio
                                    inline
                                    onSubmitted={submitted}
                                    command={{
                                        kind: "generate",
                                        id: "one",
                                        prompt,
                                    }}
                                    conversation={null}
                                    historyEnabled
                                    onOpen={() => {}}
                                />
                            </form>
                        </ImageInteractionProvider></EscapeLayerProvider>,
                    );
                await renderCard("evening");
                expect(
                    ctx.query('[data-ask-action="image-create"]'),
                ).toBeNull();
                expect(
                    ctx.query('[data-ask-action="image-gallery"]'),
                ).toBeNull();
                expect(ctx.mustQuery('[data-ask-field="image-model"]').textContent).toContain("brush · Art");
                expect(ctx.mustQuery('[data-ask-action="image-ratio"]').textContent).toContain("自动");
                const submit = '[data-ask-action="image-submit"]';
                await choose(ctx, "张数", "2 张");
                expect(ctx.mustQuery(submit).textContent).toContain("生成 2 张");
                await ctx.actFlush(async () => {
                    const button = ctx.mustQuery(submit);
                    button.click();
                    button.click();
                    await flushMicrotasks(16);
                });
                expect(requests).toHaveLength(1);
                expect(JSON.parse(String(requests[0].body))).toMatchObject({
                    requestKey: expect.any(String),
                    payload: { count: 2, prompt: "evening", modelPk: "drawing" },
                });
                expect(submitted).toHaveBeenCalledWith(expect.objectContaining({ taskId: "task" }), JSON.parse(String(requests[0].body)).payload);
                expect(ctx.query(".image-studio-card")).toBeNull();
            }),
    ).finally(() => bindApiAccount(null));
});

const imageOrigin = {
    id: "origin", userId: "owner", title: "原会话", historyEnabled: true, createdAt: 1, updatedAt: 1,
};

test("editing the second result uses its exact original, never a stale default or sibling", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const requests: string[] = [];
    await withMockFetch(
        async (input, init) => {
            const path = requestPath(input);
            if (path === "/api/ai/sources") return okEnvelopeResponse([]);
            if (path === "/api/ai/images/v2/versions") return okEnvelopeResponse([
                { id: "mother", messageId: "parent-task", conversationId: "origin", sourceId: null },
                { id: "v2", messageId: "original", conversationId: "origin", sourceId: "mother" },
            ]);
            if (path === "/api/ai/tasks/original") return okEnvelopeResponse({ taskId: "original", kind: "image-editing",
                conversationId: "origin", status: "succeeded", attempts: [{ status: "settled" }, { status: "settled" }] });
            if (path === "/api/ai/images/targets?edit=true")
                return okEnvelopeResponse([
                    { ...imageTarget, edit: true, invalidDefault: true },
                ]);
            expect(path).toBe("/api/ai/tasks");
            requests.push(String(init!.body));
            return okEnvelopeResponse({
                taskId: "edit",
                status: "succeeded",
                attempts: [],
                progress: { saved: 1 },
            });
        },
        () =>
            withMounted(async (ctx) => {
                const { ImageMessage, ImageStudio } =
                    await import("./ImageStudio.tsx");
                const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                await ctx.render(
                    <EscapeLayerProvider><ImageInteractionProvider>
                        <ImageStudio
                            inline
                            conversation={imageOrigin}
                            historyEnabled
                            onOpen={() => {}}
                        />
                        {[1, 2].map((position) => (
                            <ImageMessage
                                key={position}
                                part={{
                                    type: "image-result",
                                    position,
                                    imageId: "v" + position,
                                    sourceId: "mother",
                                    prompt: "river",
                                    assetId: "asset" + position,
                                    size: "1024x1024",
                                    modelId: "brush",
                                    modelPk: "drawing",
                                    providerName: "Art",
                                    taskId: "original",
                                    bytes: 20,
                                    mimeType: "image/png",
                                }}
                            />
                        ))}
                    </ImageInteractionProvider></EscapeLayerProvider>,
                );
                await ctx.actFlush(() =>
                    ctx.mustQuery('[aria-label="预览第 2 张图片"]').click(),
                );
                await ctx.actFlush(() => ctx.mustQuery('[aria-label="更多图片操作"]').click());
                await ctx.actFlush(() => [...ctx.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === "重新生成")!.click());
                expect(
                    ctx.mustQuery(".image-studio-proof").getAttribute("src"),
                ).toContain("/mother/file?");
                expect(
                    ctx.mustQuery<HTMLTextAreaElement>("textarea").value,
                ).toBe("river");
                await ctx.actFlush(() =>
                    ctx.mustQuery('[aria-label="修改第 2 张图片"]').click(),
                );
                await ctx.actFlush(() =>
                    [...ctx.document.querySelectorAll("button")]
                        .find((el) => el.textContent === "替换草稿")!
                        .click(),
                );
                expect(
                    ctx.mustQuery(".image-studio-proof").getAttribute("src"),
                ).toContain("/v2/file?");
                expect(ctx.document.body.textContent).toContain(
                    "指定的默认模型已不可用",
                );
                await ctx.actFlush(() => {
                    ctx.mustQuery(".image-studio-proof").dispatchEvent(
                        new Event("load"),
                    );
                    const prompt =
                        ctx.mustQuery<HTMLTextAreaElement>("textarea");
                    prompt.value = "paint in blue";
                    prompt.dispatchEvent(new Event("input", { bubbles: true }));
                });
                const submit = '[data-ask-action="image-submit"]';
                expect(ctx.mustQuery<HTMLButtonElement>(submit).disabled).toBe(
                    true,
                );
                await choose(ctx, "服务商与模型", "brush");
                await ctx.actFlush(() => ctx.mustQuery(submit).click());
                expect(requests).toHaveLength(1);
                expect(JSON.parse(requests[0])).toMatchObject({
                    kind: "image-editing",
                    payload: {
                        sourceId: "v2",
                        edit: true,
                        prompt: "paint in blue",
                    },
                });
            }),
    ).finally(() => bindApiAccount(null));
});

test("detail preserves a local draft, but a new login during upload cannot start the image task", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const posts: string[] = [];
    const headers: Headers[] = [];
    await withMockFetch(
        async (input, init) => {
            const path = requestPath(input);
            if (path.includes("/targets"))
                return okEnvelopeResponse([{ ...imageTarget, edit: true }]);
            if (init?.method !== "POST") return okEnvelopeResponse([]);
            posts.push(path);
            headers.push(new Headers(init.headers));
            bindApiAccount("owner");
            return okEnvelopeResponse({
                sourceId: "attachment:saved",
                conversationId: "created",
            });
        },
        () =>
            withMounted(async (ctx) => {
                const { ImageMessage, ImageStudio } =
                    await import("./ImageStudio.tsx");
                const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const preview = vi
                    .spyOn(URL, "createObjectURL")
                    .mockReturnValue("blob:local");
                try {
                    await ctx.render(
                        <EscapeLayerProvider><ImageInteractionProvider>
                            <ImageStudio
                                inline
                                autoOpen
                                entry="edit"
                                conversation={null}
                                historyEnabled
                                onOpen={() => {}}
                            />
                            <ImageMessage
                                part={{
                                    type: "image-result",
                                    position: 1,
                                    imageId: "old",
                                    sourceId: null,
                                    prompt: "old",
                                    assetId: "asset",
                                    size: "1024x1024",
                                    modelId: "brush",
                                    modelPk: "drawing",
                                    providerName: "Art",
                                    taskId: "original",
                                    bytes: 20,
                                    mimeType: "image/png",
                                }}
                            />
                        </ImageInteractionProvider></EscapeLayerProvider>,
                    );
                    await ctx.actFlush(() => {
                        const prompt =
                            ctx.mustQuery<HTMLTextAreaElement>("textarea");
                        prompt.value = "local edit";
                        prompt.dispatchEvent(
                            new Event("input", { bubbles: true }),
                        );
                        const input = ctx.mustQuery('input[type="file"]');
                        Object.defineProperty(input, "files", {
                            value: [
                                new File(["image"], "local.png", {
                                    type: "image/png",
                                }),
                            ],
                        });
                        input.dispatchEvent(
                            new Event("change", { bubbles: true }),
                        );
                    });
                    await ctx.actFlush(() =>
                        ctx.mustQuery(".image-studio-message").click(),
                    );
                    await ctx.actFlush(() =>
                        [
                            ...ctx.document.querySelectorAll<HTMLButtonElement>(
                                ".image-studio:not(.image-studio-card) button",
                            ),
                        ]
                            .find((el) => el.textContent === "关闭")!
                            .click(),
                    );
                    expect(
                        ctx.mustQuery<HTMLTextAreaElement>("textarea").value,
                    ).toBe("local edit");
                    expect(
                        ctx
                            .mustQuery(".image-studio-proof")
                            .getAttribute("src"),
                    ).toBe("blob:local");
                    await ctx.actFlush(() => {
                        ctx.mustQuery(".image-studio-proof").dispatchEvent(
                            new Event("load"),
                        );
                    });
                    await ctx.actFlush(() =>
                        ctx
                            .mustQuery('[data-ask-action="image-submit"]')
                            .click(),
                    );
                    expect(posts).toEqual(["/api/ai/images/references"]);
                    expect(headers[0].get("X-Expected-User-Id")).toBe("owner");
                    expect(ctx.document.body.textContent).toContain(
                        "账户已变更",
                    );
                } finally {
                    preview.mockRestore();
                }
            }),
    ).finally(() => bindApiAccount(null));
});

test("side discussions block both image commands and message proposals before loading targets", async () => {
    const calls: string[] = [];
    await withMockFetch(
        async (input) => {
            calls.push(requestPath(input));
            return okEnvelopeResponse([]);
        },
        () =>
            withMounted(async (ctx) => {
                const { ImageMessage, ImageStudio } =
                    await import("./ImageStudio.tsx");
                const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                await ctx.render(
                    <EscapeLayerProvider><ImageInteractionProvider>
                        <ImageStudio
                            inline
                            sideThread
                            command={{ kind: "generate", id: "side" }}
                            conversation={null}
                            historyEnabled
                            onOpen={() => {}}
                        />
                        <ImageMessage
                            proposalId="answer:0"
                            part={{
                                type: "image-proposal",
                                prompt: "sun",
                                edit: false,
                                count: 1,
                            }}
                        />
                    </ImageInteractionProvider></EscapeLayerProvider>,
                );
                expect(ctx.document.body.textContent).toContain("请返回主线");
                await ctx.actFlush(() =>
                    [...ctx.document.querySelectorAll("button")]
                        .find((el) => el.textContent === "关闭")!
                        .click(),
                );
                await ctx.actFlush(() =>
                    ctx.mustQuery('[data-ask-action="image-review"]').click(),
                );
                expect(ctx.document.body.textContent).toContain("请返回主线");
                expect(ctx.query("textarea")).toBeNull();
                expect(calls).toEqual([]);
            }),
    );
});

test("declining an open proposal closes its editor; empty and multiple targets require a choice", async () => {
    const calls: string[] = [];
    await withMockFetch(
        async (input, init) => {
            calls.push((init?.method ?? "GET") + " " + requestPath(input));
            return okEnvelopeResponse(
                calls.length <= 2
                    ? []
                    : [
                          imageTarget,
                          { ...imageTarget, modelPk: "other", modelId: "pen" },
                      ],
            );
        },
        () =>
            withMounted(async (ctx) => {
                const { ImageMessage, ImageStudio } =
                    await import("./ImageStudio.tsx");
                const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const { notifyAiModelsChanged } =
                    await import("../omnibox/useAiModels.ts");
                await ctx.render(
                    <EscapeLayerProvider><ImageInteractionProvider>
                        <ImageStudio
                            inline
                            conversation={null}
                            historyEnabled
                            onOpen={() => {}}
                            onManageModels={notifyAiModelsChanged}
                        />
                        <ImageMessage
                            proposalId="answer:0"
                            part={{
                                type: "image-proposal",
                                prompt: "sun",
                                edit: false,
                                count: 1,
                            }}
                        />
                    </ImageInteractionProvider></EscapeLayerProvider>,
                );
                await ctx.actFlush(() =>
                    ctx.mustQuery('[data-ask-action="image-review"]').click(),
                );
                expect(ctx.document.body.textContent).toContain(
                    "没有可用的图片生成模型",
                );
                const manage = [...ctx.host.querySelectorAll("button")].find(
                    (el) => el.textContent === "管理图片模型",
                )!;
                await ctx.actFlush(() => manage.click());
                expect(
                    ctx.mustQuery<HTMLTextAreaElement>("textarea").value,
                ).toBe("sun");
                expect(ctx.mustQuery('[data-ask-field="image-model"]').textContent)
                    .toContain("请选择模型");
                expect(
                    ctx.mustQuery<HTMLButtonElement>(
                        '[data-ask-action="image-submit"]',
                    ).disabled,
                ).toBe(true);
                await ctx.actFlush(() =>
                    ctx.mustQuery('[data-ask-action="image-dismiss"]').click(),
                );
                expect(ctx.query("textarea")).toBeNull();
                expect(calls).toEqual(
                    Array(4).fill("GET /api/ai/images/targets?edit=false"),
                );
            }),
    );
});

test("临时模式沿用图片草稿，取消恢复保留本地参考图，真正新建才清空", async () => {
    await withMockFetch(
        async (input) =>
            requestPath(input).includes("/targets")
                ? okEnvelopeResponse([{ ...imageTarget, edit: true }])
                : okEnvelopeResponse([]),
        () =>
            withMounted(async (ctx) => {
                const { SessionImages } =
                    await import("./AskComposerTools.tsx");
                // Load the editor and its UI primitives only after withMounted installs the DOM.
                const { useConversationDraft } =
                    await import("./useConversationDraft.ts");
                const { ImageInteractionProvider } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const { ImageMessage } = await import("./ImageStudio.tsx");
                const { useImageWorkspace } = await import("./useImageWorkspace.ts");
                function Editor({ temporary }: { temporary: boolean }) {
                    const draft = useConversationDraft({
                        accountId: "owner",
                        conversationId: null,
                        temporary,
                        branchId: temporary ? null : "space:one",
                        onRestore: () => {},
                        validateReference: () => true,
                    });
                    const session = {
                        studio: useImageWorkspace(draft.imageDraftIdentity),
                        editor: { draft },
                        view: {}, tasks: { tasks: [], revokedImageIds: new Set(), recoveringImageIds: new Set(), cancellingIds: new Set() },
                        feedback: { messages: {} }, messages: [],
                        conversation: null,
                        historyEnabled: !temporary,
                        spaceId: temporary ? null : "one",
                        open: vi.fn(),
                    } as unknown as AskSession;
                    return (
                        <EscapeLayerProvider><ImageInteractionProvider>
                            <button id="new-draft" onClick={draft.newDraft}>
                                新对话
                            </button>
                            <SessionImages session={session} entry="edit" />
                            <ImageMessage proposalId="restore" part={{ type: "image-proposal", prompt: "恢复任务", count: 1, edit: false }} />
                        </ImageInteractionProvider></EscapeLayerProvider>
                    );
                }
                const preview = vi
                    .spyOn(URL, "createObjectURL")
                    .mockReturnValue("blob:local");
                try {
                    await ctx.render(<Editor temporary={false} />);
                    await ctx.actFlush(() =>
                        ctx
                            .mustQuery('[data-ask-action="image-create"]')
                            .click(),
                    );
                    await ctx.actFlush(() => {
                        const input = ctx.mustQuery('input[type="file"]');
                        Object.defineProperty(input, "files", {
                            value: [
                                new File(["image"], "local.png", {
                                    type: "image/png",
                                }),
                            ],
                        });
                        input.dispatchEvent(
                            new Event("change", { bubbles: true }),
                        );
                    });
                    await choose(ctx, "张数", "3 张");
                    await ctx.render(<Editor temporary />);
                    const recover = () => ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-review"]').click());
                    await recover();
                    await ctx.actFlush(() =>
                        [...ctx.document.querySelectorAll("button")]
                            .find((el) => el.textContent === "保留原稿")!
                            .click(),
                    );
                    await ctx.render(<Editor temporary={false} />);
                    expect(
                        ctx
                            .mustQuery(".image-studio-proof")
                            .getAttribute("src"),
                    ).toBe("blob:local");
                    expect(ctx.mustQuery('[data-ask-action="image-count"]').textContent).toContain("3 张");
                    expect(
                        ctx.mustQuery<HTMLTextAreaElement>("textarea").value,
                    ).toBe("");
                    await ctx.actFlush(() =>
                        ctx.mustQuery("#new-draft").click(),
                    );
                    expect(ctx.query("textarea")).toBeNull();
                    await ctx.actFlush(() =>
                        ctx
                            .mustQuery('[data-ask-action="image-create"]')
                            .click(),
                    );
                    expect(ctx.query(".image-studio-proof")).toBeNull();
                    await recover();
                    expect(
                        ctx.mustQuery<HTMLTextAreaElement>("textarea").value,
                    ).toBe("恢复任务");
                } finally {
                    preview.mockRestore();
                }
            }),
    );
});


test("一键确认保留多规格、来源和配置，双击只发一次", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const requests: RequestInit[] = [];
    return withMockFetch(async (input, init) => {
        if (requestPath(input).includes("/targets")) return okEnvelopeResponse([imageTarget]);
        expect(requestPath(input)).toBe("/api/ai/tasks");
        requests.push(init!);
        return okEnvelopeResponse({ taskId: "created", conversationId: "new", status: "queued", attempts: [] });
    }, () => withMounted(async (ctx) => {
        const { ImageStudio, ImageInteractionProvider, ImageMessage } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const submitted = vi.fn();
        const items = [{ size: "16:9", prompt: "desktop" }, { size: "9:16", prompt: "phone" }];
        await ctx.render(<EscapeLayerProvider><ImageInteractionProvider>
            <ImageStudio inline conversation={null} spaceId="space" historyEnabled={false} onOpen={vi.fn()} onSubmitted={submitted} />
            <ImageMessage proposalId="m:0" part={{ type: "image-proposal", edit: false, prompt: "sky", count: 2, items }} />
        </ImageInteractionProvider></EscapeLayerProvider>);
        expect(ctx.host.textContent).toContain("16:9 ×1 · 9:16 ×1");
        expect(ctx.host.textContent).toContain("brush · Art（个人）");
        expect(ctx.host.textContent).not.toContain(imageTarget.origin);
        const confirm = ctx.mustQuery('[data-ask-action="image-confirm"]');
        expect(confirm.textContent).toBe("确认生成");
        await ctx.actFlush(() => { confirm.click(); confirm.click(); });
        expect(requests).toHaveLength(1);
        expect(JSON.parse(String(requests[0].body))).toMatchObject({
            requestKey: expect.any(String), kind: "image-generation",
            payload: { items, count: 2, modelPk: "drawing", configurationId: "config", historyEnabled: false,
                spaceId: "space", expectedRevision: 0, expectedBranchRevision: 0, expectedActiveLeafMessageId: null },
        });
        expect(submitted).toHaveBeenCalledWith(expect.objectContaining({ taskId: "created", conversationId: "new" }), JSON.parse(String(requests[0].body)).payload);
        expect(ctx.host.textContent).toContain("已提交");
        expect(ctx.query("textarea")).toBeNull();
    })).finally(() => bindApiAccount(null));
});

test("一键生成丢失回执后，修改参数原样提交复用同一任务键", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const requests: { requestKey: string; payload: unknown }[] = [];
    return withMockFetch(async (input, init) => {
        if (requestPath(input).includes("/targets")) return okEnvelopeResponse([imageTarget]);
        requests.push(JSON.parse(String(init?.body)));
        if (requests.length === 1) throw new TypeError("回执丢失");
        return okEnvelopeResponse({ taskId: "original", status: "queued", attempts: [] });
    }, () => withMounted(async (ctx) => {
        const { ImageStudio, ImageInteractionProvider, ImageMessage } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const submitted = vi.fn();
        const items = [{ prompt: "sky", size: "16:9" }, { prompt: "phone", size: "9:16" }];
        await ctx.render(<EscapeLayerProvider><ImageInteractionProvider>
            <ImageStudio inline conversation={null} historyEnabled onOpen={vi.fn()} onSubmitted={submitted} />
            <ImageMessage proposalId="m:0" part={{ type: "image-proposal", edit: false, prompt: "sky", count: 2, items }} />
        </ImageInteractionProvider></EscapeLayerProvider>);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-confirm"]').click());
        expect(ctx.host.textContent).toContain("未确认提交，可能已计费");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-review"]').click());
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-verify-intent"]').click());
        expect(requests).toHaveLength(2);
        expect(requests[0].requestKey).toBeTruthy();
        expect(requests[1]).toEqual(requests[0]);
        expect(submitted).toHaveBeenCalledWith(expect.objectContaining({ taskId: "original" }), requests[0].payload);
    })).finally(() => bindApiAccount(null));
});

test("生成命令恢复完整多规格草稿而不自动提交", () => {
    const calls: string[] = [];
    return withMockFetch(async (input) => {
        calls.push(requestPath(input));
        return okEnvelopeResponse([imageTarget, { ...imageTarget, modelPk: "other", modelId: "other" }]);
    }, () => withMounted(async (ctx) => {
        const { ImageStudio } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const draft = { prompt: "恢复原稿", modelPk: "drawing", edit: false, count: 2,
            items: [{ size: "16:9", prompt: "desktop" }, { size: "9:16", prompt: "phone" }] };
        await ctx.render(<EscapeLayerProvider><ImageStudio inline conversation={null} historyEnabled onOpen={vi.fn()}
            command={{ id: "restore", kind: "generate", prompt: "旧描述", draft }} /></EscapeLayerProvider>);
        expect(ctx.mustQuery<HTMLTextAreaElement>("textarea").value).toBe(draft.prompt);
        expect(ctx.mustQuery('[data-ask-field="image-model"]').textContent).toContain("brush · Art");
        expect(ctx.host.textContent).toContain("16:9：desktop");
        expect(ctx.host.textContent).toContain("9:16：phone");
        expect(ctx.mustQuery('[data-ask-action="image-submit"]').textContent).toContain("生成 2 张");
        expect(calls).not.toContain("/api/ai/tasks");
    }));
});

test("不兼容建议先选参数，自动互斥、最多四张、重复映射提示、自定义边界", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const requests: RequestInit[] = [];
    return withMockFetch(async (input, init) => {
        if (requestPath(input).includes("/targets")) return okEnvelopeResponse([imageTarget]);
        requests.push(init!);
        return okEnvelopeResponse({ taskId: "created", status: "queued", attempts: [] });
    }, () => withMounted(async (ctx) => {
        const { ImageStudio, ImageInteractionProvider, ImageMessage } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const { setInputValue } = await import("./test-helpers.ts");
        await ctx.render(<EscapeLayerProvider><ImageInteractionProvider>
            <ImageStudio inline conversation={null} historyEnabled onOpen={vi.fn()} />
            <ImageMessage proposalId="m:0" part={{ type: "image-proposal", edit: false, prompt: "sky", count: 1, size: "21:9" }} />
        </ImageInteractionProvider></EscapeLayerProvider>);
        expect(ctx.query('[data-ask-action="image-confirm"]')).toBeNull();
        const action = ctx.mustQuery('[data-ask-action="image-review"]');
        await ctx.actFlush(() => action.click());
        const submit = ctx.mustQuery<HTMLButtonElement>('[data-ask-action="image-submit"]');
        expect(submit.disabled).toBe(true);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-more"]').click());
        const chip = (label: string) => ctx.document.querySelector<HTMLButtonElement>(`button[data-ask-size="${label === "自动" ? "auto" : label}"]`)!;
        for (const label of ["16:9", "4:3", "9:16", "3:4"]) await ctx.actFlush(() => chip(label).click());
        expect(ctx.document.body.textContent).toContain("1536x1024");
        expect(chip("1:1").disabled).toBe(true);
        expect(submit.textContent).toBe("生成 4 张");
        await ctx.actFlush(() => chip("自动").click());
        expect(chip("16:9").getAttribute("aria-pressed")).toBe("false");
        const [width, height] = ctx.document.querySelectorAll<HTMLInputElement>('input[type="number"]');
        await ctx.actFlush(() => setInputValue(width, "255", ctx.env.win));
        await ctx.actFlush(() => setInputValue(height, "4096", ctx.env.win));
        expect(submit.disabled).toBe(true);
        await ctx.actFlush(() => setInputValue(width, "256", ctx.env.win));
        await ctx.actFlush(() => submit.click());
        expect(requests).toHaveLength(1);
        expect(JSON.parse(String(requests[0].body)).payload.items).toEqual([{ size: "256x4096" }]);
    })).finally(() => bindApiAccount(null));
});

test("空间内 spaces 权限非 send 时拦截生图预检", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    const access = await import("./ai-access.tsx");
    bindApiAccount("owner");
    const requests: string[] = [];
    const policy = {
        state: "ready" as const,
        policy: { ...Object.fromEntries(["chat", "tools", "spaces", "knowledge", "images", "models", "research", "comparison"].map((k) => [k, "send"])), spaces: "read" } as Record<string, "send" | "read" | "write">,
    };
    const spy = vi.spyOn(access, "useAiPolicy").mockReturnValue({
        can: () => true, state: "ready",
        refresh: async () => policy,
    } as unknown as ReturnType<typeof access.useAiPolicy>);
    try {
        await withMockFetch(async (input) => {
            const path = requestPath(input);
            requests.push(path);
            if (path.includes("/targets")) return okEnvelopeResponse([imageTarget]);
            return okEnvelopeResponse({ taskId: "should-not-create" });
        }, () => withMounted(async (ctx) => {
            const { ImageStudio, ImageInteractionProvider, ImageMessage } = await import("./ImageStudio.tsx");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            await ctx.render(<EscapeLayerProvider><ImageInteractionProvider>
                <ImageStudio inline spaceId="sp-1" conversation={null} historyEnabled onOpen={vi.fn()} />
                <ImageMessage proposalId="m:space" part={{ type: "image-proposal", edit: false, prompt: "cat", count: 1, size: "1:1" }} />
            </ImageInteractionProvider></EscapeLayerProvider>);
            // Permissions were available at render, revoked at confirmation.
            await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-confirm"]').click());
            expect(requests.filter((p) => p === "/api/ai/tasks")).toHaveLength(0);
            expect(ctx.host.textContent).toContain("当前不能发送此图片请求");

        }));
    } finally {
        spy.mockRestore();
        bindApiAccount(null);
    }
});

test("回执丢失时修改、暂存、重挂载与修订推进均不换键，未知结果只能读取原任务", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    const { setInputValue } = await import("./test-helpers.ts");
    bindApiAccount("owner");
    const posts: string[] = [];
    const reads: string[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path.includes("/targets")) return okEnvelopeResponse([imageTarget]);
        if (init?.method === "POST") {
            posts.push(String(init.body));
            if (posts.length === 1) throw new TypeError("断网");
            return okEnvelopeResponse({ taskId: "known", status: "partial", attempts: [{ receiptConflict: true }] });
        }
        reads.push(path);
        return okEnvelopeResponse({ taskId: "known", status: "unknown", attempts: [] });
    }, () => withMounted(async ctx => {
        const { ImageStudio } = await import("./ImageStudio.tsx");
        const { useImageWorkspace } = await import("./useImageWorkspace.ts");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const submitted = vi.fn();
        const dirty = { current: false };
        function Host({ revision }: { revision: number }) {
            const workspace = useImageWorkspace("one");
            return <EscapeLayerProvider><ImageStudio workspace={workspace} key={revision} conversation={{ id: "one", revision, userId: "owner", title: "原会话", historyEnabled: true, createdAt: 1, updatedAt: 1 }}
                imageDraft={dirty} historyEnabled onOpen={vi.fn()} onSubmitted={submitted} autoOpen initialPrompt="原稿" /></EscapeLayerProvider>;
        }
        await ctx.render(<Host revision={1} />);
        const click = (name: string) => ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-' + name + '"]').click());
        await click("submit");
        const field = ctx.mustQuery<HTMLTextAreaElement>("textarea");
        await ctx.actFlush(() => {
            setInputValue(field, "未发送的新稿", ctx.env.win);
            field.setSelectionRange(1, 3);
            field.dispatchEvent(new Event("select", { bubbles: true }));
        });
        await click("close");
        expect(dirty.current).toBe(true);
        await ctx.render(<Host revision={2} />);
        expect(ctx.query("textarea")).toBeNull();
        await click("create");
        const restored = ctx.mustQuery<HTMLTextAreaElement>("textarea");
        expect(restored.value).toBe("未发送的新稿");
        expect([restored.selectionStart, restored.selectionEnd]).toEqual([1, 3]);
        expect(ctx.query('[data-ask-action="image-submit"]')).toBeNull();
        expect(posts).toHaveLength(1);
        await click("verify-intent");
        expect(posts).toEqual([posts[0], posts[0]]);
        expect(JSON.parse(posts[1]).payload).toMatchObject({ expectedRevision: 1, prompt: "原稿" });
        expect(ctx.host.textContent).toContain("结果未知，可能已计费");
        expect(ctx.query('[data-ask-action="image-new-intent"]')).toBeNull();
        await click("verify-intent");
        expect(reads).toEqual(["/api/ai/tasks/known"]);
        expect(posts).toHaveLength(2);
        expect(submitted).toHaveBeenCalledTimes(1);
    })).finally(() => bindApiAccount(null));
});

test("文件选择、粘贴和拖入共用校验并保留原图；上传失败不创建任务，任务核实不再次上传", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const uploads: RequestInit[] = [];
    const tasks: string[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path.includes("/targets")) return okEnvelopeResponse([{ ...imageTarget, edit: path.includes("edit=true") }]);
        if (init?.method !== "POST") return okEnvelopeResponse([]);
        if (path.endsWith("/references")) {
            uploads.push(init);
            if (uploads.length === 1) throw new TypeError("上传中断");
            return okEnvelopeResponse({ sourceId: "attachment:1", conversationId: "begin" });
        }
        tasks.push(String(init.body));
        if (tasks.length === 1) throw new TypeError("未收到回执");
        return okEnvelopeResponse({ taskId: "verified", status: "queued", attempts: [] });
    }, () => withMounted(async ctx => {
        const { ImageStudio } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const preview = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:chosen");
        const release = vi.spyOn(URL, "revokeObjectURL");
        try {
            await ctx.render(<EscapeLayerProvider><ImageStudio autoOpen initialPrompt="原始描述" conversation={null} historyEnabled onOpen={vi.fn()} /></EscapeLayerProvider>);
            const click = (name: string) => ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-' + name + '"]').click());
            const deliver = async (kind: "paste" | "drop", ...files: File[]) => {
                const event = new Event(kind, { bubbles: true, cancelable: true });
                Object.defineProperty(event, kind === "drop" ? "dataTransfer" : "clipboardData", { value: { files } });
                await ctx.actFlush(() => { ctx.mustQuery("textarea").dispatchEvent(event); });
                return event.defaultPrevented;
            };
            const file = new File(["content"], "原图.png", { type: "image/png" });
            expect(await deliver("paste")).toBe(false);
            expect(await deliver("drop", file)).toBe(true);
            expect(ctx.mustQuery(".image-studio-proof").getAttribute("src")).toBe("blob:chosen");
            await deliver("paste", file, file);
            expect(ctx.host.textContent).toContain("一次只能选择一张");
            await deliver("drop", new File([], "empty.png", { type: "image/png" }));
            expect(ctx.host.textContent).toContain("图片文件为空");
            await deliver("paste", new File(["foo"], "bad.svg", { type: "image/svg+xml" }));
            expect(ctx.host.textContent).toContain("PNG、JPEG 或 WebP");
            await click("change-reference");
            await ctx.actFlush(() => {
                const picker = ctx.mustQuery('input[type="file"]');
                Object.defineProperty(picker, "files", { value: [{ size: 8 * 1024 * 1024 + 1, type: "image/png" }] });
                picker.dispatchEvent(new Event("change", { bubbles: true }));
            });
            expect(ctx.host.textContent).toContain("8 MB");
            expect(preview).toHaveBeenCalledTimes(1);
            expect(uploads).toHaveLength(0);
            await click("submit");
            expect(ctx.host.textContent).toContain("参考图上传失败");
            expect(tasks).toHaveLength(0);
            await click("submit");
            expect(tasks).toHaveLength(1);
            await click("close");
            expect(release).not.toHaveBeenCalled();
            await click("create");
            await click("verify-intent");
            expect(uploads).toHaveLength(2);
            expect(tasks).toEqual([tasks[0], tasks[0]]);
            expect(JSON.parse(tasks[0]).payload).toMatchObject({ prompt: "原始描述", edit: true, sourceId: "attachment:1", conversationId: "begin" });
            expect(release).toHaveBeenCalledWith("blob:chosen");
        } finally {
            preview.mockRestore();
            release.mockRestore();
        }
    })).finally(() => bindApiAccount(null));
});

test("目录变化、请求键冲突和七天过期不会自动换键或绕过核实", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    let configurationId = imageTarget.configurationId;
    const posts: string[] = [];
    await withMockFetch(async (input, init) => {
        if (requestPath(input).includes("/targets")) return okEnvelopeResponse([{ ...imageTarget, configurationId }]);
        posts.push(String(init?.body));
        if (posts.length === 2) return Response.json({ status: false, message: "请求键冲突或已过期" }, { status: 409 });
        throw new TypeError("断网");
    }, () => withMounted(async ctx => {
        const { ImageStudio } = await import("./ImageStudio.tsx");
        const { notifyAiModelsChanged } = await import("../omnibox/useAiModels.ts");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<EscapeLayerProvider><ImageStudio conversation={null} historyEnabled onOpen={vi.fn()} autoOpen initialPrompt="画猫" /></EscapeLayerProvider>);
        const click = (name: string) => ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-' + name + '"]').click());
        await click("submit");
        configurationId = "withdrawn";
        await ctx.actFlush(notifyAiModelsChanged);
        await click("verify-intent");
        expect(ctx.host.textContent).toContain("原图片模型或授权已变化");
        expect(posts).toHaveLength(1);
        configurationId = imageTarget.configurationId;
        await ctx.actFlush(notifyAiModelsChanged);
        await click("verify-intent");
        expect(ctx.host.textContent).toContain("请求键冲突或已过期");
        await click("verify-intent");
        expect(posts).toEqual([posts[0], posts[0]]);
        await click("new-intent");
        expect(posts).toHaveLength(2);
        await click("submit");
        expect(JSON.parse(posts[2]).requestKey).not.toBe(JSON.parse(posts[0]).requestKey);
        const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 7 * 86400000);
        try {
            await click("verify-intent");
            expect(posts).toHaveLength(3);
            expect(ctx.host.textContent).toContain("已过期");
        } finally { clock.mockRestore(); }
    })).finally(() => bindApiAccount(null));
});

test("相同建议按消息位置独立确认，重挂载不复活已提交按钮", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const keys = new Set<string>();
    await withMockFetch(async (input, init) => {
        if (requestPath(input).includes("/targets")) return okEnvelopeResponse([imageTarget]);
        keys.add(JSON.parse(String(init?.body)).requestKey);
        return okEnvelopeResponse({ taskId: String(keys.size), status: "queued", attempts: [] });
    }, () => withMounted(async ctx => {
        const { ImageStudio, ImageInteractionProvider, ImageMessage } = await import("./ImageStudio.tsx");
        const { useImageWorkspace } = await import("./useImageWorkspace.ts");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        function Host({ generation }: { generation: number }) {
            const workspace = useImageWorkspace("stable");
            return <EscapeLayerProvider><ImageInteractionProvider key={generation}>
                <ImageStudio inline workspace={workspace} conversation={null} historyEnabled onOpen={vi.fn()} />
                {["m:0", "m:1"].map(id => <ImageMessage key={id} proposalId={id}
                    part={{ type: "image-proposal", edit: false, prompt: "一样的描述", count: 1 }} />)}
            </ImageInteractionProvider></EscapeLayerProvider>;
        }
        await ctx.render(<Host generation={1} />);
        for (let i = 0; i < 2; i++) await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-confirm"]').click());
        await ctx.render(<Host generation={2} />);
        expect(keys.size).toBe(2);
        expect(ctx.query('[data-ask-action="image-confirm"]')).toBeNull();
        expect(ctx.host.textContent).toBe("已提交已提交");
    })).finally(() => bindApiAccount(null));
});

test("刷新后只提示重选与核实，不保存本地文件、描述、绑定或请求键", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    const { aiStage } = await import("@shared/ai/rollout.ts");
    bindApiAccount("owner");
    const posts: string[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path.endsWith("/rollout")) return okEnvelopeResponse(aiStage("send"));
        if (path.includes("/targets")) return okEnvelopeResponse([{ ...imageTarget, edit: true }]);
        if (init?.method !== "POST") return okEnvelopeResponse([]);
        posts.push(path);
        if (path.endsWith("/references")) return okEnvelopeResponse({ sourceId: "attachment:private", conversationId: "created" });
        throw new TypeError("断网");
    }, () => withMounted(async ctx => {
        const { ConfirmedAccountProvider } = await import("../../app/confirmed-account.tsx");
        const { ImageStudio } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const navigation = vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "reload" } as PerformanceNavigationTiming]);
        const preview = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:private");
        const render = (first: boolean) => ctx.render(<ConfirmedAccountProvider owner="owner"><EscapeLayerProvider>
            <ImageStudio key={String(first)} entry="edit" initialPrompt={first ? "保密描述" : undefined}
                conversation={null} historyEnabled onOpen={vi.fn()} />
        </EscapeLayerProvider></ConfirmedAccountProvider>);
        try {
            await render(true);
            await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-create"]').click());
            await ctx.actFlush(() => {
                const picker = ctx.mustQuery('input[type="file"]');
                Object.defineProperty(picker, "files", { value: [new File(["content"], "private.png", { type: "image/png" })] });
                picker.dispatchEvent(new Event("change", { bubbles: true }));
            });
            await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-submit"]').click());
            window.dispatchEvent(new Event("pagehide"));
            expect(window.sessionStorage.length).toBe(1);
            const key = window.sessionStorage.key(0)!;
            expect(window.sessionStorage.getItem(key)).toBe("filepending");
            await render(false);
            expect(ctx.host.textContent).toContain("刷新后本地参考图无法恢复，请重新选择");
            expect(ctx.host.textContent).toContain("可能已计费");
            expect(ctx.mustQuery<HTMLTextAreaElement>("textarea").value).toBe("");
            expect(ctx.query(".image-studio-proof")).toBeNull();
            expect(ctx.query('[data-ask-action="image-submit"]')).toBeNull();
            expect(window.sessionStorage.getItem(key)).toBeNull();
            expect(posts).toEqual(["/api/ai/images/references", "/api/ai/tasks"]);
        } finally { navigation.mockRestore(); preview.mockRestore(); }
    })).finally(() => bindApiAccount(null));
});


test("进入单独讨论会关闭选图，返回主线保留未提交描述且不重开图库", () => {
    const requests: string[] = [];
    return withMockFetch(async input => {
        const path = requestPath(input);
        if (path.includes("/targets")) return okEnvelopeResponse([{ ...imageTarget, edit: true }]);
        if (path.startsWith("/api/ai/images?")) {
            requests.push(path);
            return okEnvelopeResponse({ items: [], total: 0, next: null, bytes: 0 });
        }
        return okEnvelopeResponse([]);
    }, () => withMounted(async ctx => {
        const { ImageStudio } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const render = (sideThread: boolean) => ctx.render(<EscapeLayerProvider>
            <ImageStudio entry="edit" initialPrompt="保留这段描述" conversation={null} historyEnabled
                sideThread={sideThread} onOpen={vi.fn()} />
        </EscapeLayerProvider>);
        await render(false);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-create"]').click());
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="pick-gallery"]').click());
        expect(ctx.document.querySelector('[data-ask-gallery="thumb"]')).not.toBeNull();
        await render(true);
        expect(ctx.document.querySelector('[data-ask-gallery="grid"]')).toBeNull();
        await render(false);
        expect(ctx.document.querySelector("[data-ask-gallery]")).toBeNull();
        expect(ctx.document.querySelector('[role="dialog"]')).toBeNull();
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-create"]').click());
        expect(ctx.mustQuery<HTMLTextAreaElement>("textarea").value).toBe("保留这段描述");
        expect(requests).toHaveLength(1);
    }));
});

test("新生图命令先选择保留或替换；接管首轮对话时仍可改稿但不能确认或派发", async () => {
    const { setInputValue } = await import("./test-helpers.ts");
    const posts: string[] = [];
    await withMockFetch(async (input, init) => {
        if (init?.method === "POST") posts.push(requestPath(input));
        return okEnvelopeResponse([imageTarget]);
    }, () => withMounted(async ctx => {
        const { ImageStudio, ImageInteractionProvider, ImageMessage } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const render = (id: string, prompt?: string, adopting = false, bindingChat = false) => ctx.render(<EscapeLayerProvider><ImageInteractionProvider>
            <ImageStudio adopting={adopting} bindingChat={bindingChat} conversation={null} historyEnabled onOpen={vi.fn()}
                command={id ? { id, kind: "generate", prompt } : undefined} />
            <ImageMessage proposalId="p" part={{ type: "image-proposal", edit: false, prompt: "sky", count: 1 }} />
        </ImageInteractionProvider></EscapeLayerProvider>);
        const click = (label: string) => ctx.actFlush(() => [...ctx.document.querySelectorAll("button")].find(el => el.textContent === label)!.click());
        await render("", undefined, false, true);
        expect(ctx.query('[data-ask-action="image-confirm"]')).toBeNull();
        await render("", undefined, true);
        expect(ctx.query('[data-ask-action="image-confirm"]')).toBeNull();
        await render("a", "原稿");
        await click("退出");
        await render("b", "新图");
        await click("保留原稿");
        await render("resume");
        expect(ctx.mustQuery<HTMLTextAreaElement>("textarea").value).toBe("原稿");
        await click("退出");
        await render("c", "新图", true);
        await click("替换草稿");
        const prompt = ctx.mustQuery<HTMLTextAreaElement>("textarea");
        expect(prompt.value).toBe("新图");
        expect(prompt.readOnly).toBe(false);
        await ctx.actFlush(() => setInputValue(prompt, "新图修改", ctx.env.win));
        await click("参考图");
        await click("切换文生图");
        const submit = ctx.mustQuery<HTMLButtonElement>('[data-ask-action="image-submit"]');
        expect(submit.disabled).toBe(true);
        expect(ctx.host.textContent).toContain("载入后才能提交");
        await render("c", "新图", false, true);
        expect(prompt.readOnly).toBe(false);
        expect(ctx.host.textContent).toContain("正在创建对话");
        expect(submit.disabled).toBe(true);
        await ctx.actFlush(() => submit.click());
        await render("c", "新图");
        expect(prompt.value).toBe("新图修改");
        expect(submit.disabled).toBe(false);
        expect(posts).toEqual([]);
    }));
});

for (const failure of ["offline", "revoked"] as const) {
    test("未决图片提交的授权刷新与原键核实：" + failure, async () => {
        const { bindApiAccount } = await import("../../lib/api.ts");
        const { aiStage } = await import("@shared/ai/rollout.ts");
        bindApiAccount("owner");
        let interrupted = false;
        const posts: string[] = [];
        await withMockFetch(async (input, init) => {
            if (requestPath(input).endsWith("/rollout")) {
                if (interrupted && failure === "offline") throw new TypeError("offline");
                return okEnvelopeResponse(aiStage(interrupted ? "read" : "send"));
            }
            if (init?.method !== "POST") return okEnvelopeResponse([imageTarget]);
            posts.push(String(init.body));
            if (posts.length === 1) throw new TypeError("lost");
            return okEnvelopeResponse({ taskId: "known", status: "queued", attempts: [] });
        }, () => withMounted(async ctx => {
            const { ImageStudio } = await import("./ImageStudio.tsx");
            const { ConfirmedAccountProvider } = await import("../../app/confirmed-account.tsx");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            await ctx.render(<ConfirmedAccountProvider owner="owner"><EscapeLayerProvider>
                <ImageStudio conversation={null} historyEnabled onOpen={vi.fn()} />
            </EscapeLayerProvider></ConfirmedAccountProvider>);
            const click = (name: string) => ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-' + name + '"]').click());
            await click("create");
            const { setInputValue } = await import("./test-helpers.ts");
            await ctx.actFlush(() => setInputValue(ctx.mustQuery("textarea"), "原稿", ctx.env.win));
            await click("submit");
            const refresh = () => ctx.actFlush(() => { window.dispatchEvent(new Event("focus")); });
            interrupted = true;
            await refresh();
            await click("verify-intent");
            expect(posts).toHaveLength(1);
            interrupted = false;
            await refresh();
            await click("verify-intent");
            expect(posts).toEqual(failure === "offline" ? [posts[0], posts[0]] : [posts[0]]);
        })).finally(() => bindApiAccount(null));
    });
}

test("空间参考图撤权只影响改图，文生图不发送隐藏原图", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    const { aiStage } = await import("@shared/ai/rollout.ts");
    bindApiAccount("owner");
    let revoked = false;
    const posts: string[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path.endsWith("/rollout")) return okEnvelopeResponse({ ...aiStage("send"), knowledge: revoked ? "read" : "send" });
        if (path.includes("/targets")) return okEnvelopeResponse([{ ...imageTarget, edit: path.includes("edit=true") }]);
        if (path.endsWith("/sources")) return okEnvelopeResponse([{ kind: "image", available: true, spaceId: "sp", sourceId: "s", versionId: "v", revision: 1 }]);
        posts.push(String(init?.body));
        return okEnvelopeResponse({ taskId: "ok", status: "queued", attempts: [] });
    }, () => withMounted(async ctx => {
        const { ImageStudio } = await import("./ImageStudio.tsx");
        const { ConfirmedAccountProvider } = await import("../../app/confirmed-account.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const render = (open: boolean) => ctx.render(<ConfirmedAccountProvider owner="owner"><EscapeLayerProvider>
            <ImageStudio conversation={null} historyEnabled onOpen={vi.fn()} command={open ? { id: "edit", kind: "generate",
                draft: { prompt: "云", edit: true, count: 1, sourceId: "source:sp:s:v:1" } } : undefined} />
        </EscapeLayerProvider></ConfirmedAccountProvider>);
        await render(false);
        await render(true);
        const click = (name: string) => ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-' + name + '"]').click());
        await click("reference");
        revoked = true;
        await ctx.actFlush(() => { window.dispatchEvent(new Event("focus")); });
        await click("reference");
        expect(ctx.host.textContent).toContain("参考图不可用");
        expect(ctx.query(".image-studio-proof")).toBeNull();
        await click("reference");
        await click("submit");
        expect(JSON.parse(posts[0]).payload).toMatchObject({ edit: false, sourceId: null });
    })).finally(() => bindApiAccount(null));
});

test("消息详情原批次尝试未知不能复用，修改另一版本只绑定所选任务的撤权状态", async () => {
    const reads: string[] = [];
    await withMockFetch(async input => {
        const path = requestPath(input);
        if (path.endsWith("/versions")) return okEnvelopeResponse([
            { id: "parent", messageId: "b", sourceId: null, conversationId: "origin" },
            { id: "current", messageId: "a", sourceId: "parent", conversationId: "origin" },
        ]);
        if (path.includes("/targets")) return okEnvelopeResponse([{ ...imageTarget, edit: true }]);
        if (path.includes("/tasks")) reads.push(path);
        return okEnvelopeResponse([]);
    }, () => withMounted(async ctx => {
        const { ImageStudio, ImageInteractionProvider, ImageMessage } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const tasks = [{ taskId: "a", kind: "image-generation", conversationId: "origin", status: "cancelled",
            attempts: [{ status: "settled" }, { status: "unknown" }] }] as unknown as AskSession["tasks"]["tasks"];
        const render = (...revoked: string[]) => ctx.render(<EscapeLayerProvider><ImageInteractionProvider>
            <ImageStudio conversation={imageOrigin} historyEnabled tasks={tasks} revokedImageIds={new Set(revoked)} onOpen={vi.fn()} />
            <ImageMessage part={{ type: "image-result", imageId: "current", position: 1, taskId: "a", sourceId: null,
                assetId: "asset", prompt: "sky", size: "auto", mimeType: "image/png", bytes: 12,
                modelId: "brush", modelPk: "drawing", providerName: "Art" }} />
        </ImageInteractionProvider></EscapeLayerProvider>);
        await render();
        await ctx.actFlush(() => ctx.mustQuery('[aria-label="预览第 1 张图片"]').click());
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-detail-more"]').click());
        const menu = ctx.document.querySelector('[role="menu"]')!;
        expect(menu.textContent).toContain("删除");
        expect(menu.textContent).not.toMatch(/重新生成|复用提示词/);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-detail-more"]').click());
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-compare"]').click());
        await ctx.actFlush(() => [...ctx.document.querySelectorAll("button")].find(el => el.textContent === "修改版本 1")!.click());
        await render("a");
        expect(ctx.mustQuery(".image-studio-proof").getAttribute("src")).toContain("/parent/file");
        await render("b");
        expect(ctx.query(".image-studio-proof")).toBeNull();
        expect(ctx.host.textContent).toContain("参考图不可用");
        expect(reads).toEqual([]);
    }));
});

for (const interruption of ["offline", "revoked"] as const) {
    test("参考图绑定成功后再次授权中断：" + interruption, async () => {
        const { bindApiAccount } = await import("../../lib/api.ts");
        const { aiStage } = await import("@shared/ai/rollout.ts");
        bindApiAccount("owner");
        let uploads = 0;
        let recovering = false;
        const posts: string[] = [];
        await withMockFetch(async (input, init) => {
            const path = requestPath(input);
            if (path.endsWith("/rollout")) {
                if (!uploads || recovering) return okEnvelopeResponse(aiStage("send"));
                if (interruption === "offline") throw new TypeError("offline");
                return okEnvelopeResponse(aiStage("read"));
            }
            if (path.includes("/targets")) return okEnvelopeResponse([{ ...imageTarget, edit: true }]);
            if (init?.method !== "POST") return okEnvelopeResponse([]);
            if (path.endsWith("/references")) {
                uploads++;
                return okEnvelopeResponse({ sourceId: "attachment:" + uploads, conversationId: "created-" + uploads });
            }
            posts.push(String(init.body));
            return okEnvelopeResponse({ taskId: "ok", status: "queued", attempts: [] });
        }, () => withMounted(async ctx => {
            const { ImageStudio } = await import("./ImageStudio.tsx");
            const { ConfirmedAccountProvider } = await import("../../app/confirmed-account.tsx");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            const preview = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:chosen");
            try {
                await ctx.render(<ConfirmedAccountProvider owner="owner"><EscapeLayerProvider>
                    <ImageStudio conversation={null} entry="edit" initialPrompt="原图" historyEnabled onOpen={vi.fn()} />
                </EscapeLayerProvider></ConfirmedAccountProvider>);
                const click = (name: string) => ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-' + name + '"]').click());
                await click("create");
                await ctx.actFlush(() => {
                    const picker = ctx.mustQuery('input[type="file"]');
                    Object.defineProperty(picker, "files", { value: [new File(["file"], "a.png", { type: "image/png" })] });
                    picker.dispatchEvent(new Event("change", { bubbles: true }));
                });
                await click("submit");
                expect(uploads).toBe(1);
                expect(posts).toEqual([]);
                recovering = true;
                await ctx.actFlush(() => { window.dispatchEvent(new Event("focus")); });
                expect(posts).toEqual([]);
                await click("submit");
                expect(uploads).toBe(interruption === "offline" ? 1 : 2);
                expect(posts).toHaveLength(1);
                expect(JSON.parse(posts[0]).payload).toMatchObject({ sourceId: "attachment:" + uploads, conversationId: "created-" + uploads });
            } finally { preview.mockRestore(); }
        })).finally(() => bindApiAccount(null));
    });
}

test("同键核实取得任务编号后，权限恢复只能读取原任务", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    const { aiStage } = await import("@shared/ai/rollout.ts");
    bindApiAccount("owner");
    let revoked = false;
    const posts: string[] = [];
    const reads: string[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path.endsWith("/rollout")) return okEnvelopeResponse(aiStage(revoked ? "read" : "send"));
        if (path.includes("/targets")) return okEnvelopeResponse([imageTarget]);
        if (init?.method === "POST") {
            posts.push(String(init.body));
            if (posts.length === 1) throw new TypeError("lost");
            return okEnvelopeResponse({ taskId: "known", status: "unknown", attempts: [] });
        }
        reads.push(path);
        return okEnvelopeResponse({ taskId: "known", status: "succeeded", attempts: [] });
    }, () => withMounted(async ctx => {
        const { ImageStudio } = await import("./ImageStudio.tsx");
        const { ConfirmedAccountProvider } = await import("../../app/confirmed-account.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        await ctx.render(<ConfirmedAccountProvider owner="owner"><EscapeLayerProvider>
            <ImageStudio conversation={null} initialPrompt="原稿" historyEnabled onOpen={vi.fn()} />
        </EscapeLayerProvider></ConfirmedAccountProvider>);
        const click = (name: string) => ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-' + name + '"]').click());
        await click("create");
        await click("submit");
        await click("verify-intent");
        const refresh = () => ctx.actFlush(() => { window.dispatchEvent(new Event("focus")); });
        revoked = true;
        await refresh();
        await click("verify-intent");
        revoked = false;
        await refresh();
        expect(reads).toEqual([]);
        await click("verify-intent");
        expect(reads).toEqual(["/api/ai/tasks/known"]);
        expect(posts).toEqual([posts[0], posts[0]]);
        expect(ctx.query("textarea")).toBeNull();
    })).finally(() => bindApiAccount(null));
});

for (const origin of ["本地消息", "跨会话版本", "核实中撤权", "版本不匹配"] as const) {
    test("失败改图重试只绑定真正的原图任务：" + origin, async () => {
        const { bindApiAccount } = await import("../../lib/api.ts");
        bindApiAccount("owner");
        const reads: string[] = [];
        const pending = Promise.withResolvers<void>();
        await withMockFetch(async (input, init) => {
            const path = requestPath(input);
            if (path.endsWith("/versions")) {
                reads.push(path);
                if (origin === "核实中撤权") await pending.promise;
                return okEnvelopeResponse([{ id: "earlier", messageId: "other" },
                    { id: origin === "版本不匹配" ? "another" : "original", messageId: "source-task" }]);
            }
            if (path.includes("/targets")) return okEnvelopeResponse([{ ...imageTarget, edit: true }]);
            if (init?.method === "POST") return okEnvelopeResponse({ taskId: "retried", status: "queued", attempts: [] });
            return okEnvelopeResponse([]);
        }, () => withMounted(async ctx => {
            const { ImageStudio, ImageMessage, ImageInteractionProvider } = await import("./ImageStudio.tsx");
            const { ImageBatchProvider } = await import("./ImageBatchStatus.tsx");
            const { makeAiMessage } = await import("./test-helpers.ts");
            const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
            const conversation = { id: "c-1", userId: "owner", title: "改图", historyEnabled: true, createdAt: 1, updatedAt: 1 };
            const failed = { type: "image-failed", taskId: "derived", position: 2, edit: true,
                sourceId: "original", prompt: "修改", size: "auto", modelPk: "drawing", reason: "失败" } as const;
            const saved = { type: "image-result", imageId: "original", position: 1, taskId: "source-task", sourceId: null,
                assetId: "asset", prompt: "sky", size: "auto", mimeType: "image/png", bytes: 12,
                modelId: "brush", modelPk: "drawing", providerName: "Art" } as const;
            const messages = [makeAiMessage({ role: "assistant", id: "derived", parts: [
                { ...saved, taskId: "derived", imageId: "edited", sourceId: "original" }, failed] })];
            if (origin === "本地消息") messages.unshift(makeAiMessage({ role: "assistant", id: "source-task", parts: [saved] }));
            const task = { taskId: "derived", conversationId: "c-1", kind: "image-editing", status: "partial", seq: 1, generation: 1,
                progress: { saved: 1, failed: [2], count: 2 }, attempts: [{ attemptId: "one", status: "settled" }, { attemptId: "two", status: "settled" }] };
            const verify = vi.fn(async () => task);
            const submitted = vi.fn();
            const render = (...revoked: string[]) => {
                const revokedImageIds = new Set(revoked);
                const session = { conversation, messages, tasks: { tasks: [task], verify, revokedImageIds,
                    recoveringImageIds: new Set(), cancellingIds: new Set() } } as unknown as AskSession;
                return ctx.render(<EscapeLayerProvider><ImageInteractionProvider><ImageBatchProvider session={session}>
                    <ImageStudio historyEnabled conversation={conversation} onOpen={vi.fn()} revokedImageIds={revokedImageIds} onSubmitted={submitted} />
                    <ImageMessage part={failed} />
                </ImageBatchProvider></ImageInteractionProvider></EscapeLayerProvider>);
            };
            await render();
            await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-retry"]').click());
            expect(reads).toEqual(origin === "本地消息" ? [] : ["/api/ai/images/original/versions"]);
            if (origin === "核实中撤权" || origin === "版本不匹配") {
                if (origin === "核实中撤权") {
                    await render("source-task");
                    await render();
                }
                await ctx.actFlush(() => pending.resolve());
                expect(ctx.query(".image-studio-proof, textarea")).toBeNull();
                expect(ctx.host.textContent).toContain("原图已不可用");
                return;
            }
            expect(verify).toHaveBeenCalledWith("derived", "image");
            await render("derived");
            expect(ctx.mustQuery(".image-studio-proof").getAttribute("src")).toContain("/original/file");
            await render("source-task");
            expect(ctx.query(".image-studio-proof")).toBeNull();
            expect(ctx.mustQuery<HTMLButtonElement>('[data-ask-action="image-submit"]').disabled).toBe(true);
            await render();
            await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-submit"]').click());
            expect(submitted).toHaveBeenCalledWith(expect.objectContaining({ taskId: "retried" }), expect.objectContaining({ sourceId: "original" }), "source-task");
        })).finally(() => bindApiAccount(null));
    });
}

test("对话选图只传所选任务身份给本地恢复，撤权后移除预览并阻止派发", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const posts: string[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path.includes("/targets")) return okEnvelopeResponse([{ ...imageTarget, edit: true }]);
        if (path.includes("/references?")) return okEnvelopeResponse([{ id: "original", position: 2 }, { id: "attachment:one", position: null }]);
        if (init?.method !== "POST") return okEnvelopeResponse([]);
        posts.push(String(init.body));
        return okEnvelopeResponse({ taskId: "edited", status: "queued", attempts: [] });
    }, () => withMounted(async ctx => {
        const { ImageStudio } = await import("./ImageStudio.tsx");
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const submitted = vi.fn();
        const messages: AskSession["messages"] = [{
            id: "source-task", role: "assistant", conversationId: "one", parentMessageId: null, content: "", createdAt: 1,
            modelId: null, providerId: null, status: "complete", variantGroupId: null, inputTokens: null, outputTokens: null,
            parts: [{ type: "image-result", imageId: "original", position: 2, taskId: "source-task", sourceId: null,
                assetId: "asset", prompt: "sky", size: "auto", mimeType: "image/png", bytes: 12,
                modelId: "brush", modelPk: "drawing", providerName: "Art" }],
        }];
        const render = (revoked: boolean, recover = false) => ctx.render(<EscapeLayerProvider>
            <ImageStudio conversation={{ id: "one", userId: "owner", title: "原会话", historyEnabled: true, createdAt: 1, updatedAt: 1 }}
                messages={messages} revokedImageIds={new Set(revoked ? ["source-task"] : [])} autoOpen entry="edit" initialPrompt="改图"
                historyEnabled onOpen={vi.fn()} onSubmitted={submitted} command={recover ? { id: "recover", kind: "generate",
                    draft: { edit: true, count: 1, prompt: "改图", sourceId: "original", sourceTaskId: submitted.mock.calls[0][2], recoveredTaskId: "edited" } } : undefined} />
        </EscapeLayerProvider>);
        await render(false);
        await ctx.actFlush(() => ctx.mustQuery("summary").click());
        await ctx.actFlush(() => ctx.mustQuery('[alt="原消息第 2 张"]').click());
        expect(ctx.mustQuery(".image-studio-proof").getAttribute("src")).toContain("/original/file");
        await render(true);
        expect(ctx.query(".image-studio-proof")).toBeNull();
        expect(ctx.mustQuery<HTMLButtonElement>('[data-ask-action="image-submit"]').disabled).toBe(true);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-change-reference"]').click());
        expect(ctx.query('[alt="原消息第 2 张"]')).toBeNull();
        expect(ctx.query('[alt="附件 1"]')).not.toBeNull();
        await render(false);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-submit"]').click());
        expect(submitted).toHaveBeenCalledWith(expect.objectContaining({ taskId: "edited" }), expect.objectContaining({ sourceId: "original" }), "source-task");
        expect(posts).toHaveLength(1);
        expect(posts[0]).not.toContain("source-task");
        await render(false, true);
        expect(ctx.query(".image-studio-proof")).not.toBeNull();
        await render(true, true);
        expect(ctx.query(".image-studio-proof")).toBeNull();
        expect(ctx.mustQuery<HTMLButtonElement>('[data-ask-action="image-submit"]').disabled).toBe(true);
        expect(posts).toHaveLength(1);
    })).finally(() => bindApiAccount(null));
});

