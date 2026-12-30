import type { AskSession } from "./useAskSession.ts";
import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import {
    requestPath,
    withMockFetch,
    okEnvelopeResponse,
    flushMicrotasks,
} from "../../testing/helpers.ts";

test("closing an inline image command returns to the composer even while its tools trigger is mounted", () =>
    withMockFetch(
        async () => okEnvelopeResponse([]),
        () =>
            withMounted(async (ctx) => {
                const { ImageStudio } = await import("./ImageStudio.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const render = (open: boolean) =>
                    ctx.render(
                        <EscapeLayerProvider>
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
                        </EscapeLayerProvider>,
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
                            proposalId="answer:0"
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
                        .some((item) => item.label === "查看并修改"),
                ).toBe(true);
                await click("查看并修改");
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
                await click("核对生成");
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
        imageId: "result",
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
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const { createAgent } = await import("@ui-sdk/react/agent");
                const agent = createAgent();
                await ctx.render(
                    <EscapeLayerProvider>
                        <ImageStudio
                            conversation={null}
                            historyEnabled
                            onOpen={(id, message) => opened.push([id, message])}
                        />
                    </EscapeLayerProvider>,
                );
                for (const text of [
                    "图库",
                    "加载更多",
                    "加载更多",
                    "第 1 张",
                    "回原对话重新生成",
                ]) {
                    await ctx.actFlush(async () => {
                        const button = [
                            ...ctx.document.querySelectorAll("button"),
                        ].find((el) => el.textContent?.includes(text));
                        expect(button).toBeTruthy();
                        if (text === "第 1 张") {
                            expect(cursors).toEqual([
                                null,
                                "continue",
                                "continue",
                            ]);
                            expect(
                                ctx.document.body.textContent?.match(
                                    /第 \d 张/g,
                                ),
                            ).toEqual(["第 1 张", "第 2 张"]);
                        }
                        if (text === "回原对话重新生成")
                            expect(
                                agent
                                    .snapshot()
                                    .some((entry) => entry.label === text),
                            ).toBe(true);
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
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const { notifyAiModelsChanged } =
                    await import("../omnibox/useAiModels.ts");
                await ctx.render(
                    <EscapeLayerProvider>
                        <ImageStudio
                            entry="edit"
                            conversation={null}
                            historyEnabled
                            onOpen={() => {}}
                        />
                    </EscapeLayerProvider>,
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
    modelPk: "drawing",
    providerName: "Art",
    origin: "https://art.example",
    modelId: "brush",
    configurationId: "config",
    sizes: ["1024x1024"],
    preferred: false,
    edit: false,
};

for (const source of ["upload", "proposal"] as const) {
    test(
        "image review is scoped to its draft and proposal: " + source,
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
                    const { requestKey } = JSON.parse(String(init.body));
                    return Response.json(
                        {
                            status: false,
                            data: {
                                kind: "ai-cost-confirmation",
                                token: "challenge",
                                requestKey,
                                recipients: [
                                    {
                                        provider: "Art",
                                        model: "brush",
                                        price: "每张 3 元",
                                    },
                                ],
                                scope: "仅提示词和参数",
                                maximumCalls: 1,
                                images: 1,
                                eachTime: true,
                            },
                        },
                        { status: 428 },
                    );
                },
                () =>
                    withMounted(async (ctx) => {
                        const { SessionImages } =
                            await import("./AskComposerTools.tsx");
                        const { AnswerEvidence } =
                            await import("./AnswerActions.tsx");
                        const { EscapeLayerProvider } =
                            await import("../../components/ui/escape-layer-stack.tsx");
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
                                view: {},
                                conversation: null,
                                historyEnabled,
                                image: command
                                    ? { id: identity, kind: "generate" }
                                    : undefined,
                                clearImage: vi.fn(),
                                open: vi.fn(),
                            } as unknown as AskSession;
                            return ctx.render(
                                <EscapeLayerProvider>
                                    <SessionImages
                                        session={session}
                                        entry={upload ? "edit" : "generate"}
                                        onReturn={() => {}}
                                    />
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
                                </EscapeLayerProvider>,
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
                            const approve = ctx.mustQuery(
                                '[data-ask-action="approve-cost"]',
                            );
                            await render("a");
                            expect(
                                ctx.mustQuery<HTMLTextAreaElement>("textarea")
                                    .value,
                            ).toBe("changed");
                            expect(
                                ctx.query('[data-ask-action="approve-cost"]'),
                            ).toBe(approve);
                            if (upload) {
                                const first = JSON.parse(
                                    String(requests[0].body),
                                );
                                expect(first.payload.sourceId).toBe(
                                    "attachment:saved1",
                                );
                                await render("a", false, false);
                                expect(
                                    ctx.query(
                                        '[data-ask-action="approve-cost"]',
                                    ),
                                ).toBeNull();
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
                                await ctx.actFlush(() =>
                                    ctx
                                        .mustQuery(
                                            '[data-ask-action="image-submit"]',
                                        )
                                        .click(),
                                );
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
                                expect(
                                    ctx.query(
                                        '[data-ask-action="approve-cost"]',
                                    ),
                                ).not.toBeNull();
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
                                    expect(
                                        ctx.query(
                                            '[data-ask-action="approve-cost"]',
                                        ),
                                    ).toBe(approve);
                                }
                                await ctx.actFlush(() => dismiss[0].click());
                            }
                            expect(ctx.query("textarea")).toBeNull();
                            expect(
                                ctx.query('[data-ask-action="approve-cost"]'),
                            ).toBeNull();
                            expect(requests[0].signal?.aborted).toBe(true);
                            await ctx.actFlush(() => approve.click());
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

test("inline image consent is exclusive, cancelled on changes and submitted once under the reviewed key", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const requests: RequestInit[] = [];
    await withMockFetch(
        async (input, init) => {
            if (requestPath(input).includes("/targets"))
                return okEnvelopeResponse([imageTarget]);
            if (requestPath(input).includes("/images?"))
                return okEnvelopeResponse({ items: [], total: 0, bytes: 0 });
            expect(requestPath(input)).toBe("/api/ai/tasks");
            requests.push(init!);
            const { requestKey, payload } = JSON.parse(String(init!.body));
            if (new Headers(init!.headers).has("X-AI-Confirmation"))
                return okEnvelopeResponse({
                    taskId: "task",
                    status: "succeeded",
                    attempts: [],
                    progress: { saved: 2 },
                });
            return Response.json(
                {
                    status: false,
                    data: {
                        kind: "ai-cost-confirmation",
                        token: "secret-" + requests.length,
                        requestKey,
                        recipients: [
                            {
                                provider: "Art",
                                model: "brush",
                                price: "每张 3 元",
                            },
                        ],
                        scope: "仅提示词和参数",
                        maximumCalls: payload.count,
                        images: payload.count,
                        eachTime: true,
                    },
                },
                { status: 428 },
            );
        },
        () =>
            withMounted(async (ctx) => {
                const { ImageStudio } = await import("./ImageStudio.tsx");
                const { AiCostDialog } =
                    await import("../../app/AiCostDialog.tsx");
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const renderCard = (prompt: string) =>
                    ctx.render(
                        <EscapeLayerProvider>
                            <AiCostDialog />
                            <form>
                                <ImageStudio
                                    inline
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
                        </EscapeLayerProvider>,
                    );
                await renderCard("evening");
                expect(
                    ctx.query('[data-ask-action="image-create"]'),
                ).toBeNull();
                expect(
                    ctx.query('[data-ask-action="image-gallery"]'),
                ).toBeNull();
                expect(ctx.document.body.textContent).toContain(
                    "推荐唯一可用模型",
                );
                const submit = '[data-ask-action="image-submit"]';
                const approve = '[data-ask-action="approve-cost"]';
                await ctx.actFlush(() => ctx.mustQuery(submit).click());
                expect(ctx.query('[role="alertdialog"]')).toBeNull();
                expect(ctx.document.querySelectorAll(approve)).toHaveLength(1);
                expect(
                    ctx.mustQuery(".image-studio-review").textContent,
                ).toContain("每张 3 元");
                expect(
                    ctx.mustQuery(approve).hasAttribute("data-agent-confirm"),
                ).toBe(true);
                await ctx.actFlush(() => {
                    ctx.keyDown(ctx.mustQuery(approve), "Escape");
                });
                expect(ctx.query(approve)).toBeNull();
                expect(requests).toHaveLength(1);
                await ctx.actFlush(() => ctx.mustQuery(submit).click());
                await ctx.actFlush(() => {
                    window.dispatchEvent(
                        new CustomEvent("searcher:image-part", {
                            detail: "gallery",
                        }),
                    );
                });
                expect(ctx.query(approve)).toBeNull();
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
                    ctx.document.activeElement === ctx.mustQuery("textarea"),
                ).toBe(true);
                await ctx.actFlush(() => ctx.mustQuery(submit).click());
                const oldButton = ctx.mustQuery(approve);
                await ctx.actFlush(() => {
                    const count = [
                        ...ctx.document.querySelectorAll("select"),
                    ].find((el) =>
                        el.closest("label")?.textContent?.includes("张数"),
                    )!;
                    count.value = "2";
                    count.dispatchEvent(new Event("change", { bubbles: true }));
                    oldButton.click();
                });
                expect(requests).toHaveLength(3);
                expect(ctx.query(approve)).toBeNull();
                await renderCard("changed parent draft");
                expect(
                    ctx.mustQuery<HTMLTextAreaElement>("textarea").value,
                ).toBe("evening");
                await ctx.actFlush(() => ctx.mustQuery(submit).click());
                expect(ctx.mustQuery(approve).textContent).toContain(
                    "确认生成 2 张",
                );
                await ctx.actFlush(async () => {
                    const button = ctx.mustQuery(approve);
                    button.click();
                    button.click();
                    await flushMicrotasks(16);
                });
                expect(requests).toHaveLength(5);
                expect(requests[3].body).toBe(requests[4].body);
                expect(
                    new Headers(requests[4].headers).get("X-AI-Confirmation"),
                ).toBe("secret-4");
                expect(ctx.document.body.textContent).toContain("生成完成");
                await ctx.actFlush(() => {
                    window.dispatchEvent(
                        new CustomEvent("searcher:image-part", {
                            detail: { prompt: "again", count: 1, edit: false },
                        }),
                    );
                });
                expect(
                    ctx.mustQuery<HTMLTextAreaElement>("textarea").value,
                ).toBe("again");
            }),
    ).finally(() => bindApiAccount(null));
});

test("editing the second result uses its exact original, never a stale default or sibling", async () => {
    const { bindApiAccount } = await import("../../lib/api.ts");
    bindApiAccount("owner");
    const requests: string[] = [];
    await withMockFetch(
        async (input, init) => {
            const path = requestPath(input);
            if (path === "/api/ai/sources") return okEnvelopeResponse([]);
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
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                await ctx.render(
                    <EscapeLayerProvider>
                        <ImageStudio
                            inline
                            conversation={null}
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
                    </EscapeLayerProvider>,
                );
                await ctx.actFlush(() =>
                    ctx.mustQuery('[aria-label="重新生成第 2 张图片"]').click(),
                );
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
                await ctx.actFlush(() => {
                    const model = ctx.mustQuery<HTMLSelectElement>(
                        ".image-studio-fields select",
                    );
                    model.value = "drawing";
                    model.dispatchEvent(new Event("change", { bubbles: true }));
                });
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
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const preview = vi
                    .spyOn(URL, "createObjectURL")
                    .mockReturnValue("blob:local");
                try {
                    await ctx.render(
                        <EscapeLayerProvider>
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
                        </EscapeLayerProvider>,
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
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                await ctx.render(
                    <EscapeLayerProvider>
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
                    </EscapeLayerProvider>,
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
                calls.length === 1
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
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
                const { notifyAiModelsChanged } =
                    await import("../omnibox/useAiModels.ts");
                await ctx.render(
                    <EscapeLayerProvider>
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
                    </EscapeLayerProvider>,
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
                expect(ctx.mustQuery<HTMLSelectElement>("select").value).toBe(
                    "",
                );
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
                    Array(2).fill("GET /api/ai/images/targets?edit=false"),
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
                const { EscapeLayerProvider } =
                    await import("../../components/ui/escape-layer-stack.tsx");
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
                        editor: { draft },
                        view: {},
                        conversation: null,
                        historyEnabled: !temporary,
                        spaceId: temporary ? null : "one",
                        open: vi.fn(),
                    } as unknown as AskSession;
                    return (
                        <EscapeLayerProvider>
                            <button id="new-draft" onClick={draft.newDraft}>
                                新对话
                            </button>
                            <SessionImages session={session} entry="edit" />
                        </EscapeLayerProvider>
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
                        const count = ctx.mustQuery<HTMLSelectElement>(
                            ".image-studio-fields label:last-child select",
                        );
                        count.value = "3";
                        count.dispatchEvent(
                            new Event("change", { bubbles: true }),
                        );
                    });
                    await ctx.render(<Editor temporary />);
                    const recover = () =>
                        ctx.actFlush(() => {
                            window.dispatchEvent(
                                new CustomEvent("searcher:image-part", {
                                    detail: {
                                        prompt: "恢复任务",
                                        edit: false,
                                        count: 1,
                                    },
                                }),
                            );
                        });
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
                    expect(
                        ctx.mustQuery<HTMLSelectElement>(
                            ".image-studio-fields label:last-child select",
                        ).value,
                    ).toBe("3");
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
