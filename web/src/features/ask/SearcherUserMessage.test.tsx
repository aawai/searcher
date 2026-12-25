import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import { ThreadPrimitive } from "@assistant-ui/react";
import { withMounted } from "../../testing/react.ts";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { formatMentionedNotesMessage } from "./NoteMentionPicker.tsx";
import { SearcherAssistantRuntimeProvider } from "./assistant-runtime.tsx";
import {
    SearcherUserMessage,
    USER_PROMPT_COLLAPSE_HEIGHT,
} from "./SearcherUserMessage.tsx";
import { makeAiMessage } from "./test-helpers.ts";

function setTextareaValue(
    textarea: HTMLTextAreaElement,
    value: string,
    win: {
        HTMLTextAreaElement: { prototype: object };
    },
) {
    const setter = Object.getOwnPropertyDescriptor(
        win.HTMLTextAreaElement.prototype,
        "value",
    )?.set;
    if (setter) {
        setter.call(textarea, value);
    } else {
        textarea.value = value;
    }
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function renderUserThread(
    messageContent: string,
    onEditMessage: (editMessageId: string, newText: string) => Promise<void>,
) {
    const userMsg = makeAiMessage({
        id: "u-1",
        role: "user",
        content: messageContent,
        createdAt: 100,
    });
    return (
        <SearcherAssistantRuntimeProvider
            isRunning={false}
            messages={[userMsg]}
            activeLeafMessageId="u-1"
            draftCommand={{ text: "", version: 0 }}
            draftKey={0}
            onDraftChange={() => {}}
            onNewMessage={() => Promise.resolve(true)}
            onEditMessage={onEditMessage}
        >
            <ThreadPrimitive.Root>
                <ThreadPrimitive.Messages
                    components={{
                        UserMessage: SearcherUserMessage,
                        AssistantMessage: () => null,
                    }}
                />
            </ThreadPrimitive.Root>
        </SearcherAssistantRuntimeProvider>
    );
}

test("SearcherUserMessage: M3.5 renders collapsible referenced note chips and preserves or removes notes on edit-resend", async () => {
    const original = formatMentionedNotesMessage(
        [
            {
                id: "n-1",
                title: "季度规划",
                body: "第一季度目标详情",
                truncated: false,
            },
            {
                id: "n-2",
                title: "复盘报告",
                body: "复盘核心数据",
                truncated: true,
            },
        ],
        "请对比这两份笔记的重点",
    );

    await withMounted(async (ctx) => {
        const editedPayloads: Array<{ id: string; text: string }> = [];

        await ctx.render(
            renderUserThread(original, (id, text) => {
                editedPayloads.push({ id, text });
                return Promise.resolve();
            }),
        );
        await ctx.actFlush(() => {}, 20);

        // Read mode: raw protocol header is stripped from question text and rendered as chips
        const container = ctx.mustQuery(".ask-user-msg-container", ctx.host);
        const refNotes = ctx.mustQuery(".ask-user-ref-notes", container);
        const bubble = ctx.mustQuery(".ask-user-msg-bubble", container);
        const footer = ctx.mustQuery(".ask-user-footer", container);
        assertEquals(refNotes.parentElement, container);
        assertEquals(bubble.parentElement, container);
        assertEquals(footer.parentElement, container);
        assertEquals(refNotes.nextElementSibling, bubble);
        assertEquals(bubble.nextElementSibling, footer);

        const userTextEl = ctx.mustQuery(".ask-user-text", bubble);
        assertEquals(userTextEl.textContent, "请对比这两份笔记的重点");
        assertEquals(
            userTextEl.textContent?.includes("<referenced_notes>"),
            false,
        );

        const toggleBtn = ctx.mustQuery<HTMLButtonElement>(
            ".ask-user-ref-notes__toggle",
            ctx.host,
        );
        assertStringIncludes(toggleBtn.textContent ?? "", "引用 2 篇文档");
        assertStringIncludes(toggleBtn.textContent ?? "", "季度规划");
        assertStringIncludes(toggleBtn.textContent ?? "", "复盘报告");
        assertEquals(toggleBtn.getAttribute("aria-expanded"), "false");

        // Expand preview
        await ctx.actFlush(() => {
            toggleBtn.click();
        });
        assertEquals(toggleBtn.getAttribute("aria-expanded"), "true");
        assertStringIncludes(
            ctx.host.textContent ?? "",
            "第一季度目标详情",
        );

        // Enter edit mode: textarea shows ONLY real user question, chips shown above with remove buttons
        const editBtn = ctx.mustQuery<HTMLButtonElement>(
            'button[aria-label="编辑提问"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            editBtn.click();
        });

        const textarea = ctx.mustQuery<HTMLTextAreaElement>(
            'textarea[aria-label="编辑提问内容"]',
            ctx.host,
        );
        assertEquals(textarea.value, "请对比这两份笔记的重点");

        // Edit text WITHOUT removing notes -> zero silent data loss
        await ctx.actFlush(() => {
            setTextareaValue(textarea, "只列 3 条行动建议", ctx.env.win);
        });
        const saveBtn = ctx.mustQuery<HTMLButtonElement>(
            'button[type="submit"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            saveBtn.click();
        });

        assertEquals(editedPayloads.length, 1);
        assertEquals(editedPayloads[0].id, "u-1");
        assertStringIncludes(
            editedPayloads[0].text,
            "<referenced_notes>\n[引用笔记 1] 季度规划\n第一季度目标详情",
        );
        assertStringIncludes(
            editedPayloads[0].text,
            "[引用笔记 2] 复盘报告\n复盘核心数据",
        );
        assertStringIncludes(
            editedPayloads[0].text,
            "</referenced_notes>\n\n只列 3 条行动建议",
        );

        // Re-enter edit mode, remove the first note chip, and save -> renumbered remaining note preserved
        const editBtn2 = ctx.mustQuery<HTMLButtonElement>(
            'button[aria-label="编辑提问"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            editBtn2.click();
        });
        const removeFirstBtn = ctx.mustQuery<HTMLButtonElement>(
            'button[aria-label="移除引用文档：季度规划"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            removeFirstBtn.click();
        });
        const textarea2 = ctx.mustQuery<HTMLTextAreaElement>(
            'textarea[aria-label="编辑提问内容"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            setTextareaValue(textarea2, "只分析复盘报告", ctx.env.win);
        });
        const saveBtn2 = ctx.mustQuery<HTMLButtonElement>(
            'button[type="submit"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            saveBtn2.click();
        });

        assertEquals(editedPayloads.length, 2);
        assertEquals(editedPayloads[1].text.includes("季度规划"), false);
        assertStringIncludes(
            editedPayloads[1].text,
            "<referenced_notes>\n[引用笔记 1] 复盘报告\n复盘核心数据",
        );
        assertStringIncludes(
            editedPayloads[1].text,
            "</referenced_notes>\n\n只分析复盘报告",
        );
    });
});

test("SearcherUserMessage: M3.3 folds tall prompts over 240px and auto-expands on edit", async () => {
    await withMounted(async (ctx) => {
        const originalResizeObserver = globalThis.ResizeObserver;
        const callbacks: Array<() => void> = [];
        globalThis.ResizeObserver = class MockResizeObserver {
            #cb: ResizeObserverCallback;
            constructor(cb: ResizeObserverCallback) {
                this.#cb = cb;
            }
            observe() {
                callbacks.push(() => this.#cb([], this));
            }
            unobserve() {}
            disconnect() {}
        };

        try {
            await ctx.render(
                renderUserThread(
                    "很长的提问内容\n".repeat(30),
                    () => Promise.resolve(),
                ),
            );
            await ctx.actFlush(() => {}, 20);

            const wrap = ctx.mustQuery<HTMLDivElement>(
                ".ask-user-text-wrap",
                ctx.host,
            );
            Object.defineProperty(wrap, "scrollHeight", {
                value: USER_PROMPT_COLLAPSE_HEIGHT + 120,
                configurable: true,
            });
            await ctx.actFlush(() => {
                for (const trigger of callbacks) trigger();
            });

            assertEquals(wrap.classList.contains("is-collapsed"), true);
            const expandBtn = ctx.mustQuery<HTMLButtonElement>(
                ".ask-user-expand-btn",
                ctx.host,
            );
            assertEquals(expandBtn.textContent, "展开");

            // Clicking Edit auto-expands into edit mode without keeping collapsed state
            const editBtn = ctx.mustQuery<HTMLButtonElement>(
                'button[aria-label="编辑提问"]',
                ctx.host,
            );
            await ctx.actFlush(() => {
                editBtn.click();
            });
            const textarea = ctx.mustQuery<HTMLTextAreaElement>(
                'textarea[aria-label="编辑提问内容"]',
                ctx.host,
            );
            assertStringIncludes(textarea.value, "很长的提问内容");

            // Canceling edit leaves prompt expanded rather than re-collapsing
            const cancelBtn = Array.from(
                ctx.host.querySelectorAll("button"),
            ).find((b) => b.textContent === "取消") as HTMLButtonElement;
            await ctx.actFlush(() => {
                cancelBtn.click();
            });
            const wrapAfterCancel = ctx.mustQuery<HTMLDivElement>(
                ".ask-user-text-wrap",
                ctx.host,
            );
            assertEquals(
                wrapAfterCancel.classList.contains("is-collapsed"),
                false,
            );
        } finally {
            globalThis.ResizeObserver = originalResizeObserver;
        }
    });
});

test("SearcherUserMessage: image attachments open ImagePreviewDialog with multi-image navigation and Escape close", async () => {
    await withMounted(async (ctx) => {
        const userMsg = makeAiMessage({
            id: "u-img",
            role: "user",
            content: "看看这两张图",
            parts: [
                { type: "text", text: "看看这两张图" },
                {
                    type: "attachment",
                    id: "att-img-1",
                    name: "first.png",
                    mimeType: "image/png",
                    url: "/api/ai/blobs/b1",
                },
                {
                    type: "attachment",
                    id: "att-img-2",
                    name: "second.jpg",
                    mimeType: "image/jpeg",
                    data: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
                },
                {
                    type: "attachment",
                    id: "att-txt-1",
                    name: "notes.txt",
                    mimeType: "text/plain",
                    data: "hello",
                },
            ],
            createdAt: 100,
        });

        await ctx.render(
            <EscapeLayerProvider>
                <SearcherAssistantRuntimeProvider
                    isRunning={false}
                    messages={[userMsg]}
                    activeLeafMessageId="u-img"
                    draftCommand={{ text: "", version: 0 }}
                    draftKey={0}
                    onDraftChange={() => {}}
                    onNewMessage={() => Promise.resolve(true)}
                >
                    <ThreadPrimitive.Root>
                        <ThreadPrimitive.Messages
                            components={{
                                UserMessage: SearcherUserMessage,
                                AssistantMessage: () => null,
                            }}
                        />
                    </ThreadPrimitive.Root>
                </SearcherAssistantRuntimeProvider>
            </EscapeLayerProvider>,
        );
        await ctx.actFlush(() => {}, 20);

        const imgBtn1 = ctx.mustQuery<HTMLButtonElement>(
            'button[aria-label="预览图片：first.png"]',
            ctx.host,
        );
        const imgBtn2 = ctx.mustQuery<HTMLButtonElement>(
            'button[aria-label="预览图片：second.jpg"]',
            ctx.host,
        );
        assertEquals(Boolean(imgBtn1 && imgBtn2), true);
        // Non-image attachment should NOT be rendered as an image preview button
        assertEquals(
            ctx.host.querySelector('button[aria-label="预览图片：notes.txt"]'),
            null,
        );

        // Open preview on first image
        await ctx.actFlush(() => {
            imgBtn1.click();
        }, 20);

        const lightbox = document.querySelector(
            ".ask-image-lightbox",
        ) as HTMLElement | null;
        assertEquals(Boolean(lightbox), true);
        assertStringIncludes(lightbox?.textContent ?? "", "first.png");
        assertStringIncludes(lightbox?.textContent ?? "", "1 / 2");

        // Navigate to next image via button
        const nextBtn = lightbox?.querySelector<HTMLButtonElement>(
            'button[aria-label="下一张图片"]',
        );
        assertEquals(Boolean(nextBtn), true);
        await ctx.actFlush(() => {
            nextBtn?.click();
        }, 20);
        assertStringIncludes(lightbox?.textContent ?? "", "second.jpg");
        assertStringIncludes(lightbox?.textContent ?? "", "2 / 2");

        // Navigate back via ArrowLeft keyboard shortcut
        await ctx.actFlush(() => {
            document.dispatchEvent(
                new ctx.env.win.KeyboardEvent("keydown", {
                    key: "ArrowLeft",
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 20);
        assertStringIncludes(lightbox?.textContent ?? "", "first.png");
        assertStringIncludes(lightbox?.textContent ?? "", "1 / 2");

        // Close via Escape
        await ctx.actFlush(() => {
            document.dispatchEvent(
                new ctx.env.win.KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 20);
        assertEquals(document.querySelector(".ask-image-lightbox"), null);
    });
});
