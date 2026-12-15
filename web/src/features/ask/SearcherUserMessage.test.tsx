import { assertEquals, assertStringIncludes } from "@std/assert";
import { ThreadPrimitive } from "@assistant-ui/react";
import { withMounted } from "../../testing/react.ts";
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

Deno.test("SearcherUserMessage: M3.5 renders collapsible referenced note chips and preserves or removes notes on edit-resend", async () => {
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
        assertStringIncludes(toggleBtn.textContent ?? "", "引用了 2 篇笔记");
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
            'button[aria-label="移除引用笔记：季度规划"]',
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

Deno.test("SearcherUserMessage: M3.3 folds tall prompts over 240px and auto-expands on edit", async () => {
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
            assertEquals(expandBtn.textContent, "展开完整提问");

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
