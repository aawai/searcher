import {
    assert,
    assertEquals,
    assertStringIncludes,
} from "@std/assert";
import type { AiModelDto } from "../../../../src/features/ai/types.ts";
import {
    EscapeLayerProvider,
    useEscapeLayerActive,
} from "../../components/ui/escape-layer-stack.tsx";
import { sseResponse } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import {
    buildEditorAiPrompt,
    EDITOR_AI_PRESETS,
    EditorAiAssistPanel,
    EditorAiAssistTrigger,
    pickDefaultAiModel,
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

Deno.test("EditorAiAssist helpers: pickDefaultAiModel and buildEditorAiPrompt", () => {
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
    assertStringIncludes(promptFromNote, "当前笔记「架构笔记」");
    assertStringIncludes(promptFromNote, "[内容已截断，仅包含前 30 字符]");
});

Deno.test("EditorAiAssistTrigger: hides when no models exist and renders when usable model exists", () =>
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

Deno.test("EditorAiAssistPanel: streams temporary chat, never silently overwrites, and applies explicit user action", () => {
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
                    onAppendToEnd={(text) => appended.push(text)}
                    onReplaceSelection={(text) => replaced.push(text)}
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

        const streamCall = calls.find((c) => c.url === "/api/ai/chat/stream");
        assertEquals(streamCall !== undefined, true);
        assertEquals(
            (JSON.parse(streamCall!.body ?? "{}") as Record<string, unknown>)
                .historyEnabled,
            false,
        );
        assertEquals(
            calls.some((c) =>
                c.method === "DELETE" &&
                c.url.includes("/api/ai/conversations/temp-conv-1/temporary")
            ),
            true,
        );
        assertEquals(replaced.length, 0);
        assertEquals(appended.length, 0);
        assertEquals(
            query(".editor-ai-assist__preview", host)?.textContent,
            "润色后的清晰文本。",
        );

        const replaceBtn = findButton((b) =>
            Boolean(b.textContent?.includes("替换选区"))
        );
        assertEquals(replaceBtn !== undefined, true);
        await actFlush(() => replaceBtn!.click());

        assertEquals(replaced, ["润色后的清晰文本。"]);
        assertEquals(closedCount, 1);
    });
});

Deno.test("EditorAiAssistPanel: registers and releases overlay Escape layer", () =>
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

Deno.test("EditorAiAssistPanel: auto-focuses custom input on open, closes on outside press when idle, and guards while streaming", () => {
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
