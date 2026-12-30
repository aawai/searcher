import { test } from "vitest";
import {
    assert,
    assertEquals,
    assertStringIncludes,
} from "@std/assert";
import { pickDefaultAiModel } from "@shared/ai/capability.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import {
    EscapeLayerProvider,
    useEscapeLayerActive,
} from "../../components/ui/escape-layer-stack.tsx";
import { currentAiConfirmation, subscribeAiConfirmation } from "../../lib/ai-confirmation.ts";
import { notifyAiModelsChanged } from "../omnibox/useAiModels.ts";
import { okEnvelopeResponse, requestPath, sseResponse, withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { writePreferredEditorAiModelId } from "./editor-ai-helpers.ts";
import {
    buildEditorAiPrompt,
    EDITOR_AI_PRESETS,
    EditorAiAssistPanel,
    EditorAiAssistTrigger,
    type StreamFetchFn,
} from "./EditorAiAssist.tsx";

function makeModel(overrides?: Partial<AiModelDto>): AiModelDto {
    return {
        id: "m1",
        providerId: "p1",
        modelId: "gpt-4o-mini",
        displayName: "GPT-4o Mini",
        enabled: true,
        visibleToUsers: true,
        isDefault: true,
        supportsText: true,
        supportsVision: false,
        supportsTools: false,
        supportsReasoning: false,
        providerEnabled: true,
        ...overrides,
    } as AiModelDto;
}

test("EditorAiAssist helpers: pickDefaultAiModel and buildEditorAiPrompt", () => {
    assertEquals(pickDefaultAiModel([]), null);
    assertEquals(
        pickDefaultAiModel([
            makeModel({ id: "m1", isDefault: false }),
            makeModel({ id: "m2", isDefault: true }),
        ])?.id,
        "m2",
    );

    const promptFromSelection = buildEditorAiPrompt("润色", {
        selectedText: "这是一段选区文字",
        noteTitle: "测试笔记",
        noteBody: "完整正文",
    });
    assertStringIncludes(promptFromSelection, "选区文本");
    assertStringIncludes(promptFromSelection, "这是一段选区文字");

    const promptFromNote = buildEditorAiPrompt(
        "总结",
        {
            selectedText: "",
            noteTitle: "架构笔记",
            noteBody: "A".repeat(100),
        },
        30,
    );
    assertStringIncludes(promptFromNote, "当前文档「架构笔记」");
    assertStringIncludes(promptFromNote, "[内容已截断，仅包含前 30 字符]");
});

test("EditorAiAssistTrigger: hides when no models exist and renders when usable model exists", () =>
    withMounted(async ({ host, render, actFlush, query, mustQuery }) => {
        await render(
            <EditorAiAssistTrigger
                signedIn
                open={false}
                onOpen={() => {}}
                modelsOverride={[]}
            />,
        );
        assertEquals(query('button[aria-label="AI 写作辅助"]', host), null);

        let clicked = false;
        await render(
            <EditorAiAssistTrigger
                signedIn
                open={false}
                onOpen={() => {
                    clicked = true;
                }}
                modelsOverride={[makeModel()]}
            />,
        );
        const btn = mustQuery<HTMLButtonElement>(
            'button[aria-label="AI 写作辅助"]',
            host,
        );
        await actFlush(() => btn.click());
        assertEquals(clicked, true);
    }));

test("EditorAiAssistPanel: streams temporary chat, never silently overwrites, and applies explicit user action", () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const fetchFn: StreamFetchFn = (input, init) => {
        const url = String(input);
        calls.push({
            url,
            method: init?.method ?? "GET",
            body: typeof init?.body === "string" ? init.body : undefined,
        });
        if (url === "/api/ai/chat/stream") {
            return Promise.resolve(sseResponse([
                {
                    event: "meta",
                    data: {
                        conversationId: "temp-conv-1",
                        userMessageId: "u1",
                        assistantMessageId: "a1",
                        temporaryLease: {
                            id: "lease-1",
                            expiresAt: Date.now() + 60_000,
                        },
                    },
                },
                { event: "token", data: "润色后的" },
                { event: "token", data: "清晰文本。" },
                { event: "done", data: {} },
            ]));
        }
        return Promise.resolve(new Response(null, { status: 204 }));
    };

    return withMounted(async ({ host, render, actFlush, query }) => {
        const replaced: string[] = [];
        const appended: string[] = [];
        let closedCount = 0;

        await render(
            <EscapeLayerProvider>
                <EditorAiAssistPanel
                    open
                    onClose={() => {
                        closedCount += 1;
                    }}
                    context={{
                        selectedText: "原始选区文字",
                        noteTitle: "测试笔记",
                        noteBody: "完整正文内容",
                    }}
                    modelsOverride={[makeModel()]}
                    fetchFn={fetchFn}
                    onAppendToEnd={(text) => { appended.push(text); }}
                    onReplaceSelection={(text) => { replaced.push(text); }}
                />
            </EscapeLayerProvider>,
        );

        const findButton = (pred: (b: HTMLButtonElement) => boolean) =>
            Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
                pred,
            );

        const polishBtn = findButton(
            (b) => b.textContent?.trim() === EDITOR_AI_PRESETS[1].label,
        );
        assertEquals(polishBtn !== undefined, true);
        await actFlush(() => polishBtn!.click(), 30);
        assertEquals(calls.some(c=>c.url==='/api/ai/chat/stream'),false);
        await actFlush(()=>host.querySelector<HTMLButtonElement>('[data-editor-ai-confirm]')!.click(),50);

        const streamCall = calls.find((c) => c.url === "/api/ai/chat/stream");
        assertEquals(streamCall !== undefined, true);
        const payload=JSON.parse(streamCall!.body??'{}');
        assertEquals(payload.entry, "editor");
        assertEquals(payload.automaticModel, true);
        assertEquals("confirmUnknownCost" in payload, false);
        assertEquals(typeof payload.requestKey,'string');
        assertEquals(
            (JSON.parse(streamCall!.body ?? "{}") as Record<string, unknown>)
                .historyEnabled,
            false,
        );
        // Temporary conversation stays alive while panel is open for multi-turn refinement.
        assertEquals(
            calls.some((c) =>
                c.method === "DELETE" &&
                c.url.includes("/api/ai/conversations/temp-conv-1/temporary")
            ),
            false,
        );
        assertEquals(replaced.length, 0);
        assertEquals(appended.length, 0);
        assertEquals(
            query(".editor-ai-assist__preview", host)?.textContent?.trim(),
            "润色后的清晰文本。",
        );

        const replaceBtn = findButton((b) =>
            Boolean(b.textContent?.includes("替换选区"))
        );
        assertEquals(replaceBtn !== undefined, true);
        await actFlush(() => replaceBtn!.click());

        assertEquals(replaced, ["润色后的清晰文本。"]);
        assertEquals(closedCount, 1);
        assertEquals(
            calls.some((c) =>
                c.method === "DELETE" &&
                c.url.includes("/api/ai/conversations/temp-conv-1/temporary")
            ),
            true,
        );
    });
});

test("EditorAiAssistPanel: registers and releases overlay Escape layer", () =>
    withMounted(async ({ host, render, query }) => {
        const Probe = ({ open }: { open: boolean }) => {
            const active = useEscapeLayerActive("overlay");
            return (
                <div data-overlay-active={String(active)}>
                    <EditorAiAssistPanel
                        open={open}
                        onClose={() => {}}
                        context={{
                            selectedText: "",
                            noteTitle: "笔记",
                            noteBody: "正文",
                        }}
                        modelsOverride={[makeModel()]}
                        onAppendToEnd={() => {}}
                        onReplaceSelection={() => {}}
                    />
                </div>
            );
        };
        const readActive = () =>
            query("[data-overlay-active]", host)?.getAttribute(
                "data-overlay-active",
            );

        await render(
            <EscapeLayerProvider>
                <Probe open />
            </EscapeLayerProvider>,
        );
        assertEquals(readActive(), "true");

        await render(
            <EscapeLayerProvider>
                <Probe open={false} />
            </EscapeLayerProvider>,
        );
        assertEquals(readActive(), "false");
    }));

test("EditorAiAssistPanel: auto-focuses custom input on open, closes on outside press when idle, and guards while streaming", () => {
    const streamHold = Promise.withResolvers<Response>();
    const fetchFn: StreamFetchFn = (input, init) => {
        if (String(input) === "/api/ai/chat/stream") {
            return new Promise<Response>((resolve, reject) => {
                init?.signal?.addEventListener(
                    "abort",
                    () => reject(new DOMException("Aborted", "AbortError")),
                    { once: true },
                );
                streamHold.promise.then(resolve, reject);
            });
        }
        return Promise.resolve(new Response(null, { status: 204 }));
    };

    return withMounted(async ({ document, host, render, actFlush, mustQuery }) => {
        let closedCount = 0;

        await render(
            <EscapeLayerProvider>
                <div>
                    <button type="button" data-outside>
                        外部区域
                    </button>
                    <EditorAiAssistPanel
                        open
                        onClose={() => {
                            closedCount += 1;
                        }}
                        context={{
                            selectedText: "",
                            noteTitle: "测试笔记",
                            noteBody: "正文内容",
                        }}
                        modelsOverride={[makeModel()]}
                        fetchFn={fetchFn}
                        onAppendToEnd={() => {}}
                        onReplaceSelection={() => {}}
                    />
                </div>
            </EscapeLayerProvider>,
            20,
        );

        const customInput = mustQuery<HTMLInputElement>(
            ".editor-ai-assist__custom-input",
            host,
        );
        assert(
            document.activeElement === customInput,
            "Opening AI assist panel should auto-focus the custom instruction input",
        );

        // Idle state: outside pointerdown closes gracefully.
        const outsideBtn = mustQuery<HTMLButtonElement>(
            "button[data-outside]",
            host,
        );
        await actFlush(() => {
            outsideBtn.dispatchEvent(
                new PointerEvent("pointerdown", {
                    bubbles: true,
                    cancelable: true,
                }),
            );
        }, 10);
        assertEquals(closedCount, 1);

        // Start streaming: outside pointerdown must NOT close the panel.
        closedCount = 0;
        const summarizeBtn = Array.from(
            host.querySelectorAll<HTMLButtonElement>("button"),
        ).find((b) => b.textContent?.trim() === EDITOR_AI_PRESETS[0].label);
        assertEquals(summarizeBtn !== undefined, true);
        await actFlush(() => summarizeBtn!.click(), 10);
        await actFlush(()=>host.querySelector<HTMLButtonElement>('[data-editor-ai-confirm]')!.click(),50);

        await actFlush(() => {
            outsideBtn.dispatchEvent(
                new PointerEvent("pointerdown", {
                    bubbles: true,
                    cancelable: true,
                }),
            );
        }, 10);
        assertEquals(closedCount, 0);

        // Resolve stream cleanly so no pending promise leaks.
        streamHold.resolve(sseResponse([{ event: "done", data: {} }]));
        await actFlush(() => {}, 20);
    });
});

test("EditorAiAssistPanel: default fetchFn does not self-abort on re-render and streams to completion", () => {
    const calls: Array<{ url: string; method: string; aborted?: boolean }> = [];
    const originalFetch = globalThis.fetch;

    return withMounted(async ({ host, render, actFlush, query }) => {
        globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const entry = {
                url,
                method: init?.method ?? "GET",
                aborted: init?.signal?.aborted ?? false,
            };
            calls.push(entry);
            if (url === "/api/ai/chat/stream") {
                return new Promise<Response>((resolve, reject) => {
                    const signal = init?.signal;
                    const onAbort = () => {
                        entry.aborted = true;
                        reject(new DOMException("Aborted", "AbortError"));
                    };
                    if (signal?.aborted) {
                        onAbort();
                        return;
                    }
                    signal?.addEventListener("abort", onAbort, { once: true });
                    // Yield one macrotask so setIsStreaming(true) re-renders before response resolves.
                    setTimeout(() => {
                        signal?.removeEventListener("abort", onAbort);
                        if (signal?.aborted) {
                            onAbort();
                            return;
                        }
                        resolve(sseResponse([
                            {
                                event: "meta",
                                data: {
                                    conversationId: "temp-default-1",
                                    userMessageId: "u1",
                                    assistantMessageId: "a1",
                                    temporaryLease: {
                                        id: "lease-default-1",
                                        expiresAt: Date.now() + 60_000,
                                    },
                                },
                            },
                            { event: "token", data: "默认抓取" },
                            { event: "token", data: "正常输出。" },
                            { event: "done", data: {} },
                        ]));
                    }, 10);
                });
            }
            return Promise.resolve(new Response(null, { status: 204 }));
        }) as typeof globalThis.fetch;

        try {
            await render(
                <EscapeLayerProvider>
                    <EditorAiAssistPanel
                        open
                        onClose={() => {}}
                        context={{
                            selectedText: "",
                            noteTitle: "测试笔记",
                            noteBody: "原始正文",
                        }}
                        modelsOverride={[makeModel()]}
                        onAppendToEnd={() => {}}
                        onReplaceSelection={() => {}}
                    />
                </EscapeLayerProvider>,
            );

            const summarizeBtn = Array.from(
                host.querySelectorAll<HTMLButtonElement>("button"),
            ).find((b) => b.textContent?.trim() === EDITOR_AI_PRESETS[0].label);
            assertEquals(summarizeBtn !== undefined, true);
            await actFlush(() => summarizeBtn!.click(), 50);
        await actFlush(()=>host.querySelector<HTMLButtonElement>('[data-editor-ai-confirm]')!.click(),50);

            const streamCall = calls.find((c) =>
                c.url === "/api/ai/chat/stream"
            );
            assertEquals(streamCall !== undefined, true);
            assertEquals(streamCall?.aborted, false);
            assertEquals(
                query(".editor-ai-assist__preview", host)?.textContent?.trim(),
                "默认抓取正常输出。",
            );
            // Closing via close button releases the temporary conversation.
            const closeBtn = host.querySelector<HTMLButtonElement>(
                'button[aria-label="关闭 AI 辅助"]',
            );
            assertEquals(closeBtn !== null, true);
            await actFlush(() => closeBtn!.click(), 20);
            assertEquals(
                calls.some((c) =>
                    c.method === "DELETE" &&
                    c.url.includes(
                        "/api/ai/conversations/temp-default-1/temporary",
                    )
                ),
                true,
            );
        } finally {
            globalThis.fetch = originalFetch;
        }
    });
});

test("EditorAiAssistPanel: parses CRLF SSE blocks and flushes trailing block without blank line", () => {
    const encoder = new TextEncoder();
    const fetchFn: StreamFetchFn = (input) => {
        if (String(input) === "/api/ai/chat/stream") {
            const payload =
                `event: meta\r\ndata: ${
                    JSON.stringify({
                        conversationId: "temp-crlf-1",
                        userMessageId: "u1",
                        assistantMessageId: "a1",
                    })
                }\r\n\r\n` +
                `event: token\r\ndata: ${JSON.stringify("第一段")}\r\n\r\n` +
                `event: token\r\ndata: ${JSON.stringify("尾部无空行")}`;
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(encoder.encode(payload));
                    controller.close();
                },
            });
            return Promise.resolve(
                new Response(stream, {
                    status: 200,
                    headers: { "Content-Type": "text/event-stream" },
                }),
            );
        }
        return Promise.resolve(new Response(null, { status: 204 }));
    };

    return withMounted(async ({ host, render, actFlush, query }) => {
        await render(
            <EscapeLayerProvider>
                <EditorAiAssistPanel
                    open
                    onClose={() => {}}
                    context={{
                        selectedText: "",
                        noteTitle: "测试笔记",
                        noteBody: "正文",
                    }}
                    modelsOverride={[makeModel()]}
                    fetchFn={fetchFn}
                    onAppendToEnd={() => {}}
                    onReplaceSelection={() => {}}
                />
            </EscapeLayerProvider>,
        );

        const summarizeBtn = Array.from(
            host.querySelectorAll<HTMLButtonElement>("button"),
        ).find((b) => b.textContent?.trim() === EDITOR_AI_PRESETS[0].label);
        assertEquals(summarizeBtn !== undefined, true);
        await actFlush(() => summarizeBtn!.click(), 30);
        await actFlush(()=>host.querySelector<HTMLButtonElement>('[data-editor-ai-confirm]')!.click(),50);

        assertEquals(
            query(".editor-ai-assist__preview", host)?.textContent?.trim(),
            "第一段尾部无空行",
        );
    });
});

test("EditorAiAssistPanel: external open=false aborts active stream, releases temp conversation, and resets preview", () => {
    const calls: Array<{ url: string; method: string }> = [];
    let streamAborted = false;
    const encoder = new TextEncoder();
    const fetchFn: StreamFetchFn = (input, init) => {
        const url = String(input);
        calls.push({ url, method: init?.method ?? "GET" });
        if (url === "/api/ai/chat/stream") {
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(
                        encoder.encode(
                            `event: meta\ndata: ${
                                JSON.stringify({
                                    conversationId: "temp-ext-close-1",
                                    userMessageId: "u1",
                                    assistantMessageId: "a1",
                                    temporaryLease: {
                                        id: "lease-ext-1",
                                        expiresAt: Date.now() + 60_000,
                                    },
                                })
                            }\n\n` +
                                `event: token\ndata: ${
                                    JSON.stringify("流式进行中…")
                                }\n\n`,
                        ),
                    );
                    init?.signal?.addEventListener("abort", () => {
                        streamAborted = true;
                        try {
                            controller.error(
                                new DOMException("Aborted", "AbortError"),
                            );
                        } catch { /* already closed */ }
                    }, { once: true });
                },
            });
            return Promise.resolve(
                new Response(stream, {
                    status: 200,
                    headers: { "Content-Type": "text/event-stream" },
                }),
            );
        }
        return Promise.resolve(new Response(null, { status: 204 }));
    };

    return withMounted(async ({ host, render, actFlush, query }) => {
        const renderPanel = (open: boolean) =>
            render(
                <EscapeLayerProvider>
                    <EditorAiAssistPanel
                        open={open}
                        onClose={() => {}}
                        context={{
                            selectedText: "",
                            noteTitle: "测试笔记",
                            noteBody: "正文",
                        }}
                        modelsOverride={[makeModel()]}
                        fetchFn={fetchFn}
                        onAppendToEnd={() => {}}
                        onReplaceSelection={() => {}}
                    />
                </EscapeLayerProvider>,
            );

        await renderPanel(true);

        const summarizeBtn = Array.from(
            host.querySelectorAll<HTMLButtonElement>("button"),
        ).find((b) => b.textContent?.trim() === EDITOR_AI_PRESETS[0].label);
        assertEquals(summarizeBtn !== undefined, true);
        await actFlush(() => summarizeBtn!.click(), 20);
        await actFlush(()=>host.querySelector<HTMLButtonElement>('[data-editor-ai-confirm]')!.click(),50);
        assertEquals(
            query(".editor-ai-assist__preview", host)?.textContent,
            "流式进行中…",
        );

        // External close (e.g. toggling header trigger button)
        await renderPanel(false);
        await actFlush(() => {}, 20);
        assertEquals(streamAborted, true);
        assertEquals(
            calls.some((c) =>
                c.method === "DELETE" &&
                c.url.includes(
                    "/api/ai/conversations/temp-ext-close-1/temporary",
                )
            ),
            true,
        );

        // Re-open: previous output must not linger
        await renderPanel(true);
        assertEquals(query(".editor-ai-assist__preview", host), null);
    });
});

test("文档默认已隐藏时，唯一可用模型也须手动选择", () =>
    withMockFetch(async () => okEnvelopeResponse({ defaults: { chat: "" } }), () =>
        withMounted(async ({ render, host }) => {
            await render(<EscapeLayerProvider>
                <EditorAiAssistPanel open userId="no-default" onClose={() => {}}
                    context={{ selectedText: "原文", noteTitle: "标题", noteBody: "原文" }}
                    modelsOverride={[makeModel()]} onAppendToEnd={() => {}} onReplaceSelection={() => {}} />
            </EscapeLayerProvider>);
            assertStringIncludes(host.textContent ?? "", "请先选择接收文档的模型");
            assertEquals(host.querySelector(".editor-ai-assist__custom-input"), null);
        })));

test("编辑器保留用户手选的接收方，不按自动默认重新路由", () =>
    withMounted(async ({ render, actFlush, host, mustQuery }) => {
        const requests: Record<string, unknown>[] = [];
        writePreferredEditorAiModelId(localStorage, "explicit-editor", "manual");
        await render(<EscapeLayerProvider>
            <EditorAiAssistPanel open userId="explicit-editor" onClose={() => {}}
                context={{ selectedText: "原文", noteTitle: "标题", noteBody: "原文" }}
                modelsOverride={[makeModel(), makeModel({ id: "manual", modelId: "chosen", isDefault: false })]}
                fetchFn={async (_, init) => {
                    requests.push(JSON.parse(String(init?.body)));
                    return sseResponse([{ event: "done", data: {} }]);
                }}
                onAppendToEnd={() => {}} onReplaceSelection={() => {}} />
        </EscapeLayerProvider>);
        await actFlush(() => Array.from(host.querySelectorAll("button")).find(b => b.textContent === "润色")!.click());
        await actFlush(() => mustQuery<HTMLButtonElement>("[data-editor-ai-confirm]", host).click());
        localStorage.removeItem("searcher:editor-ai-model:explicit-editor");
        assertEquals(requests[0].modelId, "chosen");
        assertEquals("automaticModel" in requests[0], false);
    }));


test("编辑器刷新模型时保留输入和结果，只自动选择新默认", async () => {
    const next = Promise.withResolvers<Response>();
    const catalog = (id: string) => okEnvelopeResponse(["A", "B"].map((modelId) => makeModel({
        id: modelId, modelId, displayName: modelId, supportsStreaming: true,
        configurationId: "same", isDefault: modelId === id,
    })));
    let initial = true;
    await withMockFetch(async (input) => {
        if (requestPath(input) !== "/api/ai/models") return okEnvelopeResponse({ defaults: {} });
        if (!initial) return next.promise;
        initial = false;
        return catalog("A");
    }, () => withMounted(async ({ env, render, host, actFlush, mustQuery }) => {
        await render(<EscapeLayerProvider>
            <EditorAiAssistPanel open userId="refresh" onClose={() => {}}
                context={{ selectedText: "原文", noteTitle: "标题", noteBody: "原文" }}
                fetchFn={async () => sseResponse([{ event: "token", data: "原结果" }, { event: "done", data: {} }])}
                onAppendToEnd={() => {}} onReplaceSelection={() => {}} />
        </EscapeLayerProvider>);
        const model = () => mustQuery(".editor-ai-assist__model-select", host).textContent?.trim();
        assertEquals(model(), "A");
        await actFlush(() => Array.from(host.querySelectorAll("button")).find(b => b.textContent === "润色")!.click());
        await actFlush(() => mustQuery<HTMLButtonElement>("[data-editor-ai-confirm]", host).click());
        const draft = mustQuery<HTMLInputElement>(".editor-ai-assist__custom-input", host);
        await actFlush(() => {
            Object.getOwnPropertyDescriptor(env.win.HTMLInputElement.prototype, "value")!.set!.call(draft, "继续写");
            draft.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await actFlush(notifyAiModelsChanged);
        assertEquals(model(), "选择模型");
        assertStringIncludes(host.textContent ?? "", "原结果");
        assertEquals(mustQuery<HTMLInputElement>(".editor-ai-assist__custom-input", host).value, "继续写");
        await actFlush(() => next.resolve(catalog("B")));
        assertEquals(model(), "B");
        assertEquals(mustQuery<HTMLInputElement>(".editor-ai-assist__custom-input", host).value, "继续写");
    }));
});

test.each(["text", "cancel", "reject"])("取消或未受理微调保留首轮结果、草稿和选择：%s", (mode) =>
    withMockFetch(async () => okEnvelopeResponse({ defaults: { chat: "m1" } }), () =>
        withMounted(async ({ env, host, render, actFlush, mustQuery }) => {
            let requests = 0;
            const applied: string[] = [];
            const copied: string[] = [];
            const fetchFn: StreamFetchFn = async (path, init) => {
                if (String(path) !== "/api/ai/chat/stream") return new Response(null, { status: 204 });
                if (++requests === 1) return sseResponse([
                    { event: "meta", data: { conversationId: "temp", assistantMessageId: "a1" } },
                    { event: "token", data: mode === "text" ? "第一版" : '{"tags":["前端","后端"],"links":["设计规范","性能优化"]}' },
                    { event: "done", data: {} },
                ]);
                if (mode === "reject") return new Response(null, { status: 403 });
                return Response.json({ status: false, data: {
                    kind: "ai-cost-confirmation", token: "token", scope: "文档", eachTime: true,
                    requestKey: JSON.parse(String(init?.body)).requestKey, maximumCalls: 1, images: 0,
                    recipients: [{ provider: "服务商", model: "模型" }],
                } }, { status: 428 });
            };
            const unsubscribe = subscribeAiConfirmation(() => {});
            const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
            Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
                writeText: async (value: string) => { copied.push(value); },
            } });
            try {
                await render(<EscapeLayerProvider>
                    <EditorAiAssistPanel open userId="editor" onClose={() => {}}
                        context={{ selectedText: mode === "text" ? "原文" : "", noteTitle: "标题", noteBody: "原文" }}
                        fetchCandidatesFn={async () => ({ knownTags: ["前端", "后端"], knownNoteTitles: ["设计规范", "性能优化"] })}
                        modelsOverride={[makeModel()]} fetchFn={fetchFn} onAppendToEnd={(value) => { applied.push(value); }}
                        onReplaceSelection={(value) => { applied.push(value); }} />
                </EscapeLayerProvider>);
                const click = (label: string) => actFlush(() => {
                    const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent?.trim() === label);
                    assert(button && !button.disabled, label);
                    button.click();
                });
                await click(mode === "text" ? "润色" : "标签与双链");
                await click("确认发送");
                if (mode !== "text") {
                    await click("#后端已有");
                    await click("[[性能优化]]");
                }
                const draft = mustQuery<HTMLInputElement>(".editor-ai-assist__custom-input", host);
                await actFlush(() => {
                    Object.getOwnPropertyDescriptor(env.win.HTMLInputElement.prototype, "value")!.set!.call(draft, "再精简");
                    draft.dispatchEvent(new Event("input", { bubbles: true }));
                });
                await click("微调");
                await click("确认发送");
                if (mode !== "reject") {
                    const pending = currentAiConfirmation();
                    assert(pending);
                    await actFlush(() => pending.decide(false));
                }
                assertEquals(requests, 2);
                assertEquals(draft.value, "再精简");
                if (mode !== "text") {
                    await click("应用所选");
                    assertEquals(applied, ["#前端\n相关文档：[[设计规范]]"]);
                    return;
                }
                await click("复制");
                await click("替换选区");
                assertEquals(copied, ["第一版"]);
                assertEquals(applied, ["第一版"]);
            } finally {
                unsubscribe();
                if (original) Object.defineProperty(navigator, "clipboard", original);
                else Reflect.deleteProperty(navigator, "clipboard");
            }
        })));

test.each([false, true, "initial"] as const)("EditorAiAssistPanel: supports multi-turn refinement, retry with regenerateMessageId, Diff view, and stale target fallback (partial error: %s)", (partialError) => {
    const streamPayloads: Record<string, unknown>[] = [];
    const replies = [
        "润色后的第一版文本",
        "更精简的第二版",
        "重试后的版本",
    ];
    let replyIdx = 0;

    const fetchFn: StreamFetchFn = (input, init) => {
        if (String(input) === "/api/ai/chat/stream") {
            streamPayloads.push(
                JSON.parse(String(init?.body ?? "{}")) as Record<
                    string,
                    unknown
                >,
            );
            const idx = replyIdx++;
            return Promise.resolve(sseResponse([
                {
                    event: "meta",
                    data: {
                        conversationId: "temp-multi-1",
                        userMessageId: `u-${idx}`,
                        assistantMessageId: `a-${idx}`,
                        temporaryLease: {
                            id: "lease-multi-1",
                            expiresAt: Date.now() + 60_000,
                        },
                    },
                },
                { event: "token", data: replies[idx] ?? "fallback" },
                (partialError === true && idx === 1) || (partialError === "initial" && idx === 0)
                    ? { event: "error", data: { message: "生成中断" } }
                    : { event: "done", data: {} },
            ]));
        }
        return Promise.resolve(new Response(null, { status: 204 }));
    };

    return withMounted(async ({ env, host, render, actFlush, query, mustQuery }) => {
        const insertedBelow: string[] = [];
        await render(
            <EscapeLayerProvider>
                <EditorAiAssistPanel
                    open
                    onClose={() => {}}
                    context={{
                        selectedText: "原始选区文字",
                        noteTitle: "架构笔记",
                        noteBody: "前文 原始选区文字 后文",
                        beforeSelection: "前文",
                        afterSelection: "后文",
                    }}
                    modelsOverride={[makeModel()]}
                    fetchFn={fetchFn}
                    onAppendToEnd={() => {}}
                    onReplaceSelection={() => {}}
                    onInsertBelow={(t) => { insertedBelow.push(t); }}
                />
            </EscapeLayerProvider>,
        );

        const findBtn = (label: string) =>
            Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
                (b) => b.textContent?.trim() === label,
            );

        const draft = mustQuery<HTMLInputElement>(".editor-ai-assist__custom-input", host);
        await actFlush(() => {
            Object.getOwnPropertyDescriptor(env.win.HTMLInputElement.prototype, "value")!
                .set!.call(draft, "尚未提交的指令");
            draft.dispatchEvent(new Event("input", { bubbles: true }));
        });
        const includeContext = mustQuery<HTMLElement>('[role="checkbox"]', host);
        await actFlush(() => includeContext.click(), 10);
        // Turn 1: Polish preset with explicit permission for nearby text.
        await actFlush(() => findBtn("润色")!.click(), 40);
        await actFlush(()=>host.querySelector<HTMLButtonElement>('[data-editor-ai-confirm]')!.click(),50);
        assertEquals(streamPayloads.length, 1);
        assertEquals(streamPayloads[0].conversationId, undefined);
        assertStringIncludes(
            String(streamPayloads[0].message),
            "<note_context>",
        );

        const draftValue = () => mustQuery<HTMLInputElement>(".editor-ai-assist__custom-input", host).value;
        assertEquals(draftValue(), "尚未提交的指令");
        if (partialError === "initial") {
            await actFlush(() => findBtn("重试")!.click());
            await actFlush(() => host.querySelector<HTMLButtonElement>("[data-editor-ai-confirm]")!.click());
            assertEquals(streamPayloads[1].regenerateMessageId, "a-0");
            assertEquals(draftValue(), "尚未提交的指令");
            await actFlush(() => findBtn("微调")!.click());
            await actFlush(() => host.querySelector<HTMLButtonElement>("[data-editor-ai-confirm]")!.click());
            assertEquals(streamPayloads[2].conversationId, "temp-multi-1");
            assertEquals(streamPayloads[2].message, "尚未提交的指令");
            assertEquals(draftValue(), "");
            return;
        }

        // Switch to Diff view
        const diffBtn = findBtn("对比");
        assert(diffBtn !== undefined, "Diff toggle should appear for selection rewrite");
        await actFlush(() => diffBtn!.click(), 10);
        assert(query(".editor-ai-assist__diff", host) !== null);

        // Turn 2: Follow-up refinement reuses conversationId
        const input = mustQuery<HTMLInputElement>(
            ".editor-ai-assist__custom-input",
            host,
        );
        const setter = Object.getOwnPropertyDescriptor(
            env.win.HTMLInputElement.prototype,
            "value",
        )?.set;
        await actFlush(() => {
            setter?.call(input, "再精简一半");
            input.dispatchEvent(new Event("input", { bubbles: true }));
        }, 10);
        const submitBtn = findBtn("微调");
        assert(
            submitBtn !== undefined && !submitBtn.disabled,
            `Expected enabled 微调 button, found=${submitBtn?.textContent} disabled=${submitBtn?.disabled} inputVal=${input.value}`,
        );
        await actFlush(() => submitBtn!.click(), 40);
        await actFlush(()=>host.querySelector<HTMLButtonElement>('[data-editor-ai-confirm]')!.click(),50);
        assertEquals(streamPayloads.length, 2);
        assertEquals(streamPayloads[1].conversationId, "temp-multi-1");
        assertEquals(streamPayloads[1].message, "再精简一半");

        // Retry uses regenerateMessageId
        const retryBtn = findBtn("重试");
        assert(retryBtn !== undefined);
        await actFlush(() => retryBtn!.click(), 40);
        assertEquals(host.querySelector('[aria-label="确认发送范围"] pre')?.textContent, "再精简一半");
        await actFlush(()=>host.querySelector<HTMLButtonElement>('[data-editor-ai-confirm]')!.click(),50);
        assertEquals(streamPayloads.length, 3);
        assertEquals(streamPayloads[2].conversationId, "temp-multi-1");
        assertEquals(streamPayloads[2].regenerateMessageId, "a-1");

        // Insert below works
        const belowBtn = findBtn("插入下方");
        assert(belowBtn !== undefined);
        await actFlush(() => belowBtn!.click(), 20);
        assertEquals(insertedBelow, ["重试后的版本"]);

        // Stale target degrades safely: hides replace/insert-below and shows notice
        await render(
            <EscapeLayerProvider>
                <EditorAiAssistPanel
                    open
                    onClose={() => {}}
                    context={{
                        selectedText: "原始选区文字",
                        noteTitle: "架构笔记",
                        noteBody: "已变更后的正文",
                    }}
                    modelsOverride={[makeModel()]}
                    fetchFn={fetchFn}
                    targetStale
                    onAppendToEnd={() => {}}
                    onReplaceSelection={() => {}}
                    onInsertBelow={() => {}}
                />
            </EscapeLayerProvider>,
        );
        await actFlush(() => findBtn("润色")!.click(), 40);
        assertEquals(host.querySelector("[data-editor-ai-confirm]"), null);
        assertEquals(findBtn("替换选区"), undefined);
        assertEquals(findBtn("插入下方"), undefined);
        assertEquals(findBtn("插入末尾"), undefined);
        assertEquals(streamPayloads.length, 3);
        assertStringIncludes(
            host.textContent ?? "",
            "文档已变化，请关闭后重新选择内容",
        );
    });
});

test("EditorAiAssistPanel: a rejected native edit keeps the suggestion available", () =>
    withMounted(async ({ host, render, actFlush }) => {
        let closed = false;
        await render(<EscapeLayerProvider>
            <EditorAiAssistPanel open onClose={() => { closed = true; }}
                context={{ selectedText: "原文", noteTitle: "标题", noteBody: "原文" }}
                modelsOverride={[makeModel()]}
                fetchFn={() => Promise.resolve(sseResponse([
                    { event: "token", data: "保留这条建议" }, { event: "done", data: {} },
                ]))}
                onAppendToEnd={() => false}
                onReplaceSelection={() => false} />
        </EscapeLayerProvider>);
        for (const label of ["润色", "确认发送", "替换选区"]) {
            await actFlush(() => {
                const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent?.trim() === label);
                assert(button, label);
                button.click();
            }, 20);
        }
        assertEquals(closed, false);
        assertStringIncludes(host.textContent ?? "", "未能应用建议");
        assertStringIncludes(host.textContent ?? "", "保留这条建议");
    }));

test("EditorAiAssistPanel: rejection on revalidation blocks writes and never resends document text", () =>
    withMounted(async ({ host, render, actFlush }) => {
        const requests: string[] = [];
        const applied: string[] = [];
        let allowed = true;
        await render(<EscapeLayerProvider>
            <EditorAiAssistPanel open onClose={() => {}}
                context={{ selectedText: "选中文字", noteTitle: "不应发出的标题", noteBody: "不应发出的全文", beforeSelection: "私有前文", afterSelection: "私有后文" }}
                modelsOverride={[makeModel()]}
                verifyTarget={() => Promise.resolve(allowed)}
                fetchFn={(_input, init) => {
                    requests.push(String(init?.body));
                    return Promise.resolve(sseResponse([
                        { event: "token", data: "建议" }, { event: "done", data: {} },
                    ]));
                }}
                onAppendToEnd={text => { applied.push(text); }}
                onReplaceSelection={text => { applied.push(text); }} />
        </EscapeLayerProvider>);
        const click = (label: string) => actFlush(() => {
            const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent?.trim() === label);
            assert(button, label);
            button.click();
        }, 20);
        await click("润色");
        assertEquals(requests, []);
        await click("确认发送");
        assertStringIncludes(requests[0], "选中文字");
        assert(!requests[0].includes("不应发出的全文"));
        assert(!requests[0].includes("不应发出的标题"));
        assert(!requests[0].includes("私有前文"));
        assert(!requests[0].includes("私有后文"));
        allowed = false;
        await click("替换选区");
        assertEquals(applied, []);
        assertEquals(requests.length, 1);
        assertStringIncludes(host.textContent ?? "", "请关闭后重新选择内容");
    }));

test("EditorAiAssistPanel: structured title candidates, tags/wikilinks chips, and Ask handoff", () => {
    let mode: "title" | "tags-links" = "title";
    const fetchFn: StreamFetchFn = (input) => {
        if (String(input) === "/api/ai/chat/stream") {
            const token = mode === "title"
                ? '["精炼架构复盘", "搜索器升级记"]'
                : '{"tags":["前端","新标签","123"],"links":["设计规范","不存在的笔记"]}';
            return Promise.resolve(sseResponse([
                {
                    event: "meta",
                    data: {
                        conversationId: `temp-${mode}`,
                        userMessageId: "u1",
                        assistantMessageId: "a1",
                    },
                },
                { event: "token", data: token },
                { event: "done", data: {} },
            ]));
        }
        return Promise.resolve(new Response(null, { status: 204 }));
    };

    return withMounted(async ({ host, render, actFlush }) => {
        const appliedTitles: string[] = [];
        const appended: string[] = [];
        const askedDrafts: Array<string | undefined> = [];

        await render(
            <EscapeLayerProvider>
                <EditorAiAssistPanel
                    open
                    onClose={() => {}}
                    context={{
                        selectedText: "",
                        noteTitle: "旧标题",
                        noteBody: "这是一篇关于前端架构的笔记",
                    }}
                    modelsOverride={[makeModel()]}
                    fetchFn={fetchFn}
                    fetchCandidatesFn={() =>
                        Promise.resolve({
                            knownTags: ["前端", "后端"],
                            knownNoteTitles: ["设计规范", "性能优化"],
                        })}
                    onAppendToEnd={(t) => { appended.push(t); }}
                    onReplaceSelection={() => {}}
                    onApplyTitle={(t) => { appliedTitles.push(t); }}
                    onAskWithNote={(d) => {
                        askedDrafts.push(d);
                    }}
                />
            </EscapeLayerProvider>,
        );

        const findBtn = (pred: (b: HTMLButtonElement) => boolean) =>
            Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
                pred,
            );

        // 1. Ask handoff trigger
        const askBtn = host.querySelector<HTMLButtonElement>(
            'button[aria-label="转到 AI 问答"]',
        );
        assert(askBtn !== null);
        await actFlush(() => askBtn!.click(), 10);
        assertEquals(askedDrafts.length, 1);

        // 2. Title generation -> click candidate applies directly to title
        mode = "title";
        await actFlush(
            () => findBtn((b) => b.textContent?.trim() === "生成标题")!.click(),
            40,
        );
        await actFlush(()=>host.querySelector<HTMLButtonElement>('[data-editor-ai-confirm]')!.click(),50);
        const titleChoice = findBtn((b) =>
            b.textContent?.trim() === "精炼架构复盘"
        );
        assert(titleChoice !== undefined);
        await actFlush(() => titleChoice!.click(), 20);
        assertEquals(appliedTitles, ["精炼架构复盘"]);

        // 3. Tags & links -> filters invalid/hallucinated and applies selected
        mode = "tags-links";
        await actFlush(
            () => findBtn((b) => b.textContent?.trim() === "标签与双链")!.click(),
            40,
        );
        await actFlush(()=>host.querySelector<HTMLButtonElement>('[data-editor-ai-confirm]')!.click(),50);
        assert(
            findBtn((b) => b.textContent?.includes("[[设计规范]]")) !==
                undefined,
        );
        assertEquals(
            findBtn((b) => b.textContent?.includes("不存在的笔记")),
            undefined,
        );
        const applyBtn = findBtn((b) => b.textContent?.trim() === "应用所选");
        assert(applyBtn !== undefined);
        await actFlush(() => applyBtn!.click(), 20);
        assertEquals(appended, ["#前端 #新标签\n相关文档：[[设计规范]]"]);
    });
});

test("EditorAiAssistPanel: transitions cleanly from empty models to loaded models without hook-order error", async () => {
    await withMounted(async ({ render, host }) => {
        const renderWithModels = (models: AiModelDto[]) => (
            <EscapeLayerProvider>
                <EditorAiAssistPanel
                    open
                    onClose={() => {}}
                    context={{
                        selectedText: "",
                        noteTitle: "测试笔记",
                        noteBody: "测试正文",
                    }}
                    signedIn
                    modelsOverride={models}
                    onAppendToEnd={() => {}}
                    onReplaceSelection={() => {}}
                />
            </EscapeLayerProvider>
        );

        await render(renderWithModels([]));
        assertEquals(host.querySelector(".editor-ai-assist__panel"), null);

        await render(renderWithModels([makeModel()]));
        assert(host.querySelector(".editor-ai-assist__panel") !== null);
    });
});

test("迟到的标签候选不能覆盖新确认内容或重开确认", () =>
    withMounted(async ({ host, render, actFlush }) => {
        const candidates = Promise.withResolvers<{ knownTags: string[]; knownNoteTitles: string[] }>();
        await render(
            <EscapeLayerProvider>
                <EditorAiAssistPanel
                    open
                    onClose={() => {}}
                    context={{ selectedText: "", noteTitle: "文章", noteBody: "正文" }}
                    modelsOverride={[makeModel()]}
                    fetchCandidatesFn={() => candidates.promise}
                    onAppendToEnd={() => {}}
                    onReplaceSelection={() => {}}
                />
            </EscapeLayerProvider>,
        );
        const click = (label: string) => actFlush(() =>
            Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!.click(),
        );
        await click("标签与双链");
        await click("生成标题");
        const confirmed = host.querySelector("details pre")!.textContent;
        assertStringIncludes(confirmed!, "正文");
        await actFlush(() => candidates.resolve({ knownTags: [], knownNoteTitles: ["私密标题"] }));
        assertEquals(host.querySelector("details pre")!.textContent, confirmed);
        await click("取消");
        assertEquals(host.querySelector("[data-editor-ai-confirm]"), null);
    }));
