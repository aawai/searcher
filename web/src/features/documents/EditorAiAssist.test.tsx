import { assertEquals, assertStringIncludes } from "@std/assert";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { AiModelDto } from "../../../../src/features/ai/types.ts";
import {
    EscapeLayerProvider,
    useEscapeLayerActive,
} from "../../components/ui/escape-layer-stack.tsx";
import {
    buildEditorAiPrompt,
    EDITOR_AI_PRESETS,
    EditorAiAssistPanel,
    EditorAiAssistTrigger,
    pickDefaultAiModel,
    type StreamFetchFn,
} from "./EditorAiAssist.tsx";

function setupDom() {
    const win = new Window();
    const props = [
        "window",
        "document",
        "navigator",
        "HTMLElement",
        "SVGElement",
        "HTMLDivElement",
        "HTMLButtonElement",
        "HTMLInputElement",
        "DocumentFragment",
        "Element",
        "Node",
        "Event",
        "CustomEvent",
        "MouseEvent",
        "KeyboardEvent",
        "PointerEvent",
        "ResizeObserver",
        "MutationObserver",
        "getComputedStyle",
        "requestAnimationFrame",
        "cancelAnimationFrame",
    ] as const;
    const originals = new Map<string, PropertyDescriptor | undefined>();
    for (const key of props) {
        originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, {
            value: (win as unknown as Record<string, unknown>)[
                key === "window" ? "self" : key
            ],
            configurable: true,
            writable: true,
        });
    }
    const originalAct =
        (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

    return {
        window: win,
        document: win.document,
        restore() {
            for (const [key, desc] of originals) {
                if (desc) {
                    Object.defineProperty(globalThis, key, desc);
                } else {
                    delete (globalThis as Record<string, unknown>)[key];
                }
            }
            if (originalAct !== undefined) {
                (globalThis as Record<string, unknown>)
                    .IS_REACT_ACT_ENVIRONMENT = originalAct;
            } else {
                delete (globalThis as Record<string, unknown>)
                    .IS_REACT_ACT_ENVIRONMENT;
            }
            void win.close();
        },
    };
}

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

function makeSseResponse(events: Array<{ event: string; data: unknown }>): Response {
    const encoder = new TextEncoder();
    const chunks = events.map(
        (e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`,
    );
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const chunk of chunks) {
                controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
        },
    });
    return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
    });
}

Deno.test("EditorAiAssist helpers: pickDefaultAiModel and buildEditorAiPrompt", () => {
    assertEquals(pickDefaultAiModel([]), null);
    const m1 = makeModel({ id: "m1", isDefault: false });
    const m2 = makeModel({ id: "m2", isDefault: true });
    assertEquals(pickDefaultAiModel([m1, m2])?.id, "m2");

    const promptFromSelection = buildEditorAiPrompt("润色", {
        selectedText: "这是一段选区文字",
        noteTitle: "测试笔记",
        noteBody: "完整正文",
    });
    assertStringIncludes(promptFromSelection, "选区文本");
    assertStringIncludes(promptFromSelection, "这是一段选区文字");

    const promptFromNote = buildEditorAiPrompt("总结", {
        selectedText: "",
        noteTitle: "架构笔记",
        noteBody: "A".repeat(100),
    }, 30);
    assertStringIncludes(promptFromNote, "当前笔记「架构笔记」");
    assertStringIncludes(promptFromNote, "[内容已截断，仅包含前 30 字符]");
});

Deno.test("EditorAiAssistTrigger: hides when no models exist and renders when usable model exists", async () => {
    const dom = setupDom();
    try {
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);

        await act(() => {
            root.render(
                <EditorAiAssistTrigger
                    signedIn
                    open={false}
                    onOpen={() => {}}
                    modelsOverride={[]}
                />,
            );
        });
        assertEquals(
            container.querySelector('button[aria-label="AI 写作辅助"]'),
            null,
        );

        let clicked = false;
        await act(() => {
            root.render(
                <EditorAiAssistTrigger
                    signedIn
                    open={false}
                    onOpen={() => {
                        clicked = true;
                    }}
                    modelsOverride={[makeModel()]}
                />,
            );
        });
        const btn = container.querySelector(
            'button[aria-label="AI 写作辅助"]',
        ) as unknown as HTMLButtonElement | null;
        assertEquals(btn !== null, true);

        await act(() => {
            btn!.click();
        });
        assertEquals(clicked, true);

        await act(() => {
            root.unmount();
        });
    } finally {
        dom.restore();
    }
});

Deno.test("EditorAiAssistPanel: streams temporary chat, never silently overwrites, and applies explicit user action", async () => {
    const dom = setupDom();
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const fetchFn: StreamFetchFn = (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({
            url,
            method,
            body: typeof init?.body === "string" ? init.body : undefined,
        });
        if (url === "/api/ai/chat/stream") {
            return Promise.resolve(makeSseResponse([
                {
                    event: "meta",
                    data: {
                        conversationId: "temp-conv-1",
                        userMessageId: "u1",
                        assistantMessageId: "a1",
                        temporaryLease: { id: "lease-1", expiresAt: Date.now() + 60_000 },
                    },
                },
                { event: "token", data: "润色后的" },
                { event: "token", data: "清晰文本。" },
                { event: "done", data: {} },
            ]));
        }
        return Promise.resolve(new Response(null, { status: 204 }));
    };

    try {
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);

        const replaced: string[] = [];
        const appended: string[] = [];
        let closedCount = 0;

        await act(() => {
            root.render(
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
        });

        try {
            // Find the "润色" preset button
            const buttons = Array.from(
                container.querySelectorAll("button"),
            ) as unknown as HTMLButtonElement[];
            const polishBtn = buttons.find((b) =>
                b.textContent?.trim() === EDITOR_AI_PRESETS[1].label
            );
            assertEquals(polishBtn !== undefined, true);

            await act(async () => {
                polishBtn!.click();
                await new Promise((r) => setTimeout(r, 30));
            });

            // Verify temporary request (historyEnabled: false) was sent
            const streamCall = calls.find((c) =>
                c.url === "/api/ai/chat/stream"
            );
            assertEquals(streamCall !== undefined, true);
            const payload = JSON.parse(streamCall!.body ?? "{}") as Record<
                string,
                unknown
            >;
            assertEquals(payload.historyEnabled, false);

            // Verify temporary conversation cleanup was triggered
            assertEquals(
                calls.some((c) =>
                    c.method === "DELETE" &&
                    c.url.includes("/api/ai/conversations/temp-conv-1/temporary")
                ),
                true,
            );

            // Never silently overwrites original text
            assertEquals(replaced.length, 0);
            assertEquals(appended.length, 0);

            // Streamed preview is visible
            const preview = container.querySelector(
                ".editor-ai-assist__preview",
            );
            assertEquals(preview?.textContent, "润色后的清晰文本。");

            // Explicit user click on "替换选区" applies replacement and closes panel
            const afterButtons = Array.from(
                container.querySelectorAll("button"),
            ) as unknown as HTMLButtonElement[];
            const replaceBtn = afterButtons.find((b) =>
                b.textContent?.includes("替换选区")
            );
            assertEquals(replaceBtn !== undefined, true);

            await act(() => {
                replaceBtn!.click();
            });

            assertEquals(replaced, ["润色后的清晰文本。"]);
            assertEquals(closedCount, 1);
        } finally {
            await act(() => {
                root.unmount();
            });
        }
    } finally {
        dom.restore();
    }
});

Deno.test("EditorAiAssistPanel: registers and releases overlay Escape layer", async () => {
    const dom = setupDom();
    try {
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);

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

        await act(() => {
            root.render(
                <EscapeLayerProvider>
                    <Probe open />
                </EscapeLayerProvider>,
            );
        });

        try {
            assertEquals(
                container.querySelector("[data-overlay-active]")?.getAttribute(
                    "data-overlay-active",
                ),
                "true",
            );

            await act(() => {
                root.render(
                    <EscapeLayerProvider>
                        <Probe open={false} />
                    </EscapeLayerProvider>,
                );
            });

            assertEquals(
                container.querySelector("[data-overlay-active]")?.getAttribute(
                    "data-overlay-active",
                ),
                "false",
            );
        } finally {
            await act(() => {
                root.unmount();
            });
        }
    } finally {
        dom.restore();
    }
});
