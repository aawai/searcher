import { useLayoutEffect, useState as useMentionState } from "react";
import { clearAccountDrafts, deviceKey, epochKey, ownerPrefix } from "../../app/session-drafts.ts";
import { DraftStore, scopeKey } from "./draft-store.ts";
import { useConversationDraft } from "./useConversationDraft.ts";
import { readFile } from "node:fs/promises";
import { expect, test, vi } from "vitest";
import { SearcherAttachmentAdapter } from "./SearcherAttachmentAdapter.ts";
import { assertEquals, assertStringIncludes } from "@std/assert";
import * as fflate from "fflate";
import { ThreadPrimitive, useAui } from "@assistant-ui/react";
import type { AiCapabilitiesDto, AiModelDto } from "@shared/ai/types.ts";
import { withMounted } from "../../testing/react.ts";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { SearcherAssistantRuntimeProvider } from "./assistant-runtime.tsx";
import { SearcherComposer } from "./SearcherComposer.tsx";
import type { MentionedNoteItem } from "./NoteMentionPicker.tsx";
import { makeAiMessage } from "./test-helpers.ts";

const TEST_MODEL: AiModelDto = {
    id: "m-vision",
    providerId: "p-1",
    modelId: "vision-model",
    displayName: "Vision Model",
    enabled: true,
    visibleToUsers: true,
    isDefault: true,
    supportsText: true,
    supportsVision: true,
    supportsTools: true,
    supportsStreaming: true,
    supportsReasoning: false,
    reasoningEfforts: [],
    defaultReasoningEffort: null,
    reasoningCapabilitySource: "preset",
    isReasoningStrict: false,
    nativeWebSearchMode: "disabled",
    updatedAt: 1000,
};

function makePngFile(name = "sample.png"): File {
    const pngBytes = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    return new File([pngBytes], name, { type: "image/png" });
}

function ComposerHarness({
    draftKey = 0,
    mentionCommand,
    onReady,
    incompatible = false,
    appsAvailable = true,
    alternateSearch = false,
    onComposer,
}: {
    onComposer?: (api: ReturnType<typeof useAui>) => void;
    incompatible?: boolean;
    appsAvailable?: boolean;
    alternateSearch?: boolean;
    draftKey?: number;
    mentionCommand?: { note: MentionedNoteItem; version: number };
    onReady?: (controls: {
        addAttachment: (file: File) => Promise<void>;
    }) => void;
}) {
    const aui = useAui();
    const [tools, setTools] = useMentionState({ apps: incompatible, webSearch: false });
    const [items, setItems] = useMentionState<MentionedNoteItem[]>(
        mentionCommand ? [mentionCommand.note] : [],
    );
    useLayoutEffect(() => {
        onComposer?.(aui);
        onReady?.({
            addAttachment: (file: File) => aui.composer.addAttachment(file),
        });
    }, [aui, onComposer, onReady]);

    return (
        <SearcherComposer
            models={alternateSearch
                ? [TEST_MODEL, { ...TEST_MODEL, id: "other", nativeWebSearchMode: "gemini_native" }]
                : [TEST_MODEL]}
            modelOptions={[
                {
                    id: TEST_MODEL.id,
                    label: TEST_MODEL.displayName,
                    provider: "Test",
                },
            ]}
            selectedModelId={TEST_MODEL.id}
            onSelectModel={() => {}}
            generationConfig={{}}
            onChangeGenerationConfig={() => {}}
            supportsTools={!incompatible}
            toolsConfig={tools}
            onChangeToolsConfig={(next) => setTools({ apps: !!next.apps, webSearch: !!next.webSearch })}
            capabilities={{ tools: { apps: appsAvailable } } as AiCapabilitiesDto}
            layoutMode="adaptive"
            draftKey={draftKey}
            mentions={items}
            onMentionsChange={setItems}
        />
    );
}

function renderComposer({
    onComposer,
    draftKey = 0,
    mentionCommand,
    onReady,
    onNewMessage = () => Promise.resolve(true),
    incompatible,
    appsAvailable,
    alternateSearch,
}: {
    onComposer?: (api: ReturnType<typeof useAui>) => void;
    incompatible?: boolean;
    appsAvailable?: boolean;
    alternateSearch?: boolean;
    draftKey?: number;
    mentionCommand?: { note: MentionedNoteItem; version: number };
    onReady?: (controls: {
        addAttachment: (file: File) => Promise<void>;
    }) => void;
    onNewMessage?: () => Promise<boolean>;
}) {
    const userMsg = makeAiMessage({ id: "u-1", role: "user", content: "hi" });
    return (
        <EscapeLayerProvider>
            <SearcherAssistantRuntimeProvider
                isRunning={false}
                messages={[userMsg]}
                activeLeafMessageId="u-1"
                supportsVision
                draftCommand={{ text: "", version: 0 }}
                draftKey={draftKey}
                onDraftChange={() => {}}
                onNewMessage={onNewMessage}
            >
                <ThreadPrimitive.Root>
                    <ComposerHarness
                        key={
                            String(draftKey) +
                            ":" +
                            (mentionCommand?.version ?? 0)
                        }
                        draftKey={draftKey}
                        incompatible={incompatible}
                        appsAvailable={appsAvailable}
                        alternateSearch={alternateSearch}
                        mentionCommand={mentionCommand}
                        onReady={onReady}
                        onComposer={onComposer}
                    />
                </ThreadPrimitive.Root>
            </SearcherAssistantRuntimeProvider>
        </EscapeLayerProvider>
    );
}

test("选词回车保留原生行为与输入焦点，换行后普通回车只发送一次", () =>
    withMounted(async (ctx) => {
        const sent = vi.fn(async () => true);
        let aui!: ReturnType<typeof useAui>;
        await ctx.render(renderComposer({ onNewMessage: sent, onComposer: (runtime) => { aui = runtime; } }));
        await ctx.actFlush(() => aui.composer.setText("草稿"));
        const field = ctx.mustQuery<HTMLTextAreaElement>('[aria-label="向 AI 提问"]');
        await ctx.actFlush(() => {
            field.focus();
            field.dispatchEvent(new window.CompositionEvent("compositionstart", { bubbles: true }));
            expect(ctx.keyDown(field, "Enter", { isComposing: true }).defaultPrevented).toBe(false);
            expect(ctx.keyDown(field, "Enter").defaultPrevented).toBe(false);
            field.dispatchEvent(new window.CompositionEvent("compositionend", { bubbles: true }));
            expect(ctx.keyDown(field, "Enter", { keyCode: 229 }).defaultPrevented).toBe(false);
            expect(ctx.keyDown(field, "Enter", { shiftKey: true }).defaultPrevented).toBe(false);
        });
        expect(sent).not.toHaveBeenCalled();
        expect(ctx.document.activeElement).toBe(field);
        expect(field.value).toBe("草稿");
        await ctx.actFlush(() => { ctx.keyDown(field, "Enter"); });
        expect(sent).toHaveBeenCalledTimes(1);
    }));

test("附件失败与字段关联，成功添加或重选只清除对应文件的错误", () =>
    withMounted(async (ctx) => {
        await ctx.render(renderComposer({}));
        const field = ctx.mustQuery('[aria-label="向 AI 提问"]');
        const input = ctx.mustQuery<HTMLInputElement>('input[type="file"]');
        const upload = (files: File[]) => ctx.actFlush(() => {
            Object.defineProperty(input, "files", { value: files, configurable: true });
            input.dispatchEvent(new window.Event("change", { bubbles: true }));
        }, 40);
        await upload([new File([], "first.txt"), new File([], "second.txt"), makePngFile()]);
        const alert = ctx.mustQuery('[role="alert"]');
        const description = ctx.document.getElementById(field.getAttribute("aria-describedby")!);
        expect(alert.contains(description)).toBe(true);
        expect(description?.textContent).toContain("first.txt");
        expect(description?.textContent).toContain("second.txt");
        expect(ctx.mustQuery(".ask-composer__attachment-name").textContent).toBe("sample.png");
        await upload([new File(["ok"], "first.txt")]);
        expect(alert.textContent).not.toContain("first.txt");
        expect(alert.textContent).toContain("second.txt");
        await ctx.actFlush(() => ctx.mustQuery('[aria-label="关闭错误提示"]').click());
        expect(ctx.query('[role="alert"]')).toBeNull();
        expect(field.hasAttribute("aria-describedby")).toBe(false);
        expect(ctx.document.activeElement).toBe(field);
    }));

test("同名旧读取晚到，不能清除后来重选的失败提示", () =>
    withMounted(async () => {
        const slow = makePngFile("photo.png");
        const { reader, finishRead } = holdImageRead(slow);
        const reported = vi.fn();
        const adapter = new SearcherAttachmentAdapter(reported);
        const invalid = makePngFile("photo.png");
        Object.defineProperty(invalid, "size", { value: 6 * 1024 * 1024 });
        try {
            await expect(adapter.add({ file: invalid })).rejects.toThrow("5 MB");
            const pending = adapter.add({ file: slow });
            await expect(adapter.add({ file: invalid })).rejects.toThrow("5 MB");
            finishRead();
            await pending;
            expect(reported).toHaveBeenLastCalledWith(expect.stringContaining("photo.png"));
        } finally {
            reader.mockRestore();
        }
    }));

test("an attachment still being decoded cannot complete in another draft", async () => {
    await withMounted(async () => {
        const adapter = new SearcherAttachmentAdapter();
        const pending = adapter.add({ file: makePngFile("old.png") });
        adapter.reset();
        const next = adapter.add({ file: makePngFile("new.png") });
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        await expect(next).resolves.toMatchObject({ name: "new.png" });
        expect(adapter.count).toBe(1);
    });
});

function holdImageRead(pending: File) {
    let finish!: () => void;
    const reader = vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader, file) {
        const complete = () => {
            Object.defineProperty(this, "result", { value: "data:image/png;base64,iVBORw0KGgo=" });
            this.onload?.(new ProgressEvent("load") as ProgressEvent<FileReader>);
        };
        if (file === pending) finish = complete;
        else complete();
    });
    return { finishRead: () => finish(), reader };
}

test("a slow image blocks partial sends by button, Enter and submit until the whole picker batch is ready", () =>
    withMounted(async (ctx) => {
        const pending = makePngFile("slow.png");
        const { reader, finishRead } = holdImageRead(pending);
        const sent = vi.fn(async () => true);
        try {
            let aui!: ReturnType<typeof useAui>;
            await ctx.render(renderComposer({ onNewMessage: sent, onComposer: (runtime) => { aui = runtime; } }));
            await ctx.actFlush(() => aui.composer.setText("Compare these"));
            const field = ctx.mustQuery<HTMLTextAreaElement>(".ask-composer__textarea");
            const input = ctx.mustQuery<HTMLInputElement>('input[type="file"]');
            const files = [makePngFile("first.png"), pending, makePngFile("last.png")];
            Object.defineProperty(input, "files", { value: files, configurable: true });
            await ctx.actFlush(() => {
                input.dispatchEvent(new window.Event("change", { bubbles: true }));
            }, 40);
            const send = () => ctx.mustQuery<HTMLButtonElement>('[data-ask-action="send"]');
            expect(ctx.mustQuery(".is-processing").textContent).toContain("slow.png");
            await ctx.actFlush(() => {
                send().click();
                ctx.keyDown(field, "Enter");
                ctx.mustQuery(".ask-composer-surface").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
            });
            expect(sent).not.toHaveBeenCalled();
            expect(field.value).toBe("Compare these");
            await ctx.actFlush(finishRead, 40);
            await ctx.actFlush(() => send().click(), 40);
            expect(sent).toHaveBeenCalledExactlyOnceWith("Compare these",
                files.map(({ name }) => expect.objectContaining({ name })), expect.anything());
        } finally {
            reader.mockRestore();
        }
    }));

test("a picker batch cannot follow the shared runtime into a replacement composer", () =>
    withMounted(async (ctx) => {
        const pending = makePngFile("pending.png");
        const { reader, finishRead } = holdImageRead(pending);
        try {
            await ctx.render(renderComposer({ draftKey: 1 }));
            const input = ctx.mustQuery<HTMLInputElement>('input[type="file"]');
            Object.defineProperty(input, "files", { value: [pending, makePngFile("private.png")], configurable: true });
            await ctx.actFlush(() => { input.dispatchEvent(new window.Event("change", { bubbles: true })); });
            let add!: (file: File) => Promise<void>;
            await ctx.render(renderComposer({ draftKey: 2, onReady: c => { add = c.addAttachment; } }));
            await ctx.actFlush(() => finishRead());
            await ctx.actFlush(() => add(makePngFile("next.png")));
            expect(Array.from(ctx.host.querySelectorAll(".ask-composer__attachment-name"), node => node.textContent))
                .toEqual(["next.png"]);
        } finally {
            reader.mockRestore();
        }
    }));

test("application search follows server availability even for a tool-capable model", async () => {
    await withMounted(async (ctx) => {
        await ctx.render(renderComposer({ appsAvailable: false }));
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>('[data-ask-action="settings"]').click());
        const toggle = () => ctx.mustQuery<HTMLButtonElement>('[data-ask-tool="apps"]', document.body);
        expect(toggle().disabled).toBe(true);
        await ctx.actFlush(() => toggle().click());
        expect(toggle().getAttribute("aria-checked")).toBe("false");
        await ctx.render(renderComposer({ appsAvailable: true }));
        await ctx.actFlush(() => toggle().click());
        expect(toggle().getAttribute("aria-checked")).toBe("true");
    });
});

test("联网搜索两个入口均可借用其他模型，失去支持后仍可关闭", async () => {
    await withMounted(async (ctx) => {
        await ctx.render(renderComposer({ alternateSearch: true }));
        const quick = ctx.mustQuery<HTMLButtonElement>('[data-ask-action="web-search-toggle"]');
        expect(quick.getAttribute("aria-disabled")).not.toBe("true");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="settings"]').click());
        const toggle = () => ctx.mustQuery<HTMLButtonElement>('[data-ask-tool="webSearch"]', document.body);
        expect(toggle().parentElement?.textContent).toContain("联网搜索需切换模型");
        await ctx.actFlush(() => toggle().click());
        expect(quick.getAttribute("aria-pressed")).toBe("true");
        await ctx.render(renderComposer({ alternateSearch: false }));
        await ctx.actFlush(() => toggle().click());
        expect(quick.getAttribute("aria-pressed")).toBe("false");
        expect(quick.getAttribute("aria-disabled")).toBe("true");
        expect(toggle().disabled).toBe(true);
    });
});

test("incompatible tools stay visibly enabled until switched off", async () => {
    await withMounted(async (ctx) => {
        await ctx.render(renderComposer({ incompatible: true }));
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>('[data-ask-action="settings"]').click());
        const toggle = () => ctx.mustQuery<HTMLButtonElement>('[data-ask-tool="apps"]', document.body);
        expect(toggle().getAttribute("aria-checked")).toBe("true");
        await ctx.actFlush(() => toggle().click());
        expect(toggle().getAttribute("aria-checked")).toBe("false");
        expect(toggle().disabled).toBe(true);
    });
});

for (const action of ["clear", "choose", "remote", "edit", "logout", "localLogout"]) test(action + " removes real composer attachments without restoring their marker", async () => {
    await withMounted(async (ctx) => {
        let draft!: ReturnType<typeof useConversationDraft>;
        let add!: (file: File) => Promise<void>;
        function Editor() {
            const [key, setKey] = useMentionState(0);
            const [command, setCommand] = useMentionState({ text: "", version: 0 });
            draft = useConversationDraft({
                accountId: "clear-owner",
                conversationId: "chat",
                branchId: null,
                temporary: false,
                validateReference: () => true,
                onRestore: (text) => setCommand((c) => ({ text, version: c.version + 1 })),
            });
            useLayoutEffect(() => setKey((value) => value + 1), [draft.identity]);
            return (
                <EscapeLayerProvider>
                    <SearcherAssistantRuntimeProvider
                        isRunning={false}
                        messages={[]}
                        draftKey={key}
                        draftCommand={command}
                        onDraftChange={draft.change}
                        onAttachmentCountChange={draft.attachments}
                        onNewMessage={async () => true}
                    >
                        <ThreadPrimitive.Root>
                            <ComposerHarness draftKey={key} onReady={(c) => { add = c.addAttachment; }} />
                        </ThreadPrimitive.Root>
                    </SearcherAssistantRuntimeProvider>
                </EscapeLayerProvider>
            );
        }
        await ctx.render(<Editor />);
        await ctx.actFlush(() => add(makePngFile("private.png")));
        const selector = 'button[aria-label="预览图片：private.png"]';
        ctx.mustQuery(selector);
        expect(draft.current?.attachments).toBe(true);
        if (action === "choose" || action === "remote" || action === "edit") {
            const store = new DraftStore("clear-owner");
            const close = store.connect(() => {});
            const other = store.save(draft.current!.scope, false, action === "edit" ? draft.current : undefined, {
                text: "no files", attachments: false, refs: [],
            })!;
            close();
            const key = ownerPrefix("clear-owner") + "data:" + localStorage.getItem(deviceKey) + ":" + scopeKey(other.scope) + other.revision;
            await ctx.actFlush(() => {
                window.dispatchEvent(Object.assign(new window.Event("storage"), { key, newValue: JSON.stringify(other) }));
            });
            if (action === "remote" || action === "edit") {
                const removed = draft.current!;
                const removedKey = key.slice(0, -other.revision.length) + removed.revision;
                await ctx.actFlush(() => {
                    localStorage.removeItem(removedKey);
                    window.dispatchEvent(Object.assign(new window.Event("storage"), { key: removedKey, newValue: null }));
                });
                if (action === "edit") {
                    ctx.mustQuery(selector);
                    expect(draft.superseded).toBe(true);
                    await ctx.actFlush(() => draft.choose(other));
                }
            } else await ctx.actFlush(() => draft.choose(other));
            expect(draft.current?.text).toBe("no files");
            expect(draft.current?.attachments).toBe(false);
        } else if (action === "logout" || action === "localLogout") {
            await ctx.actFlush(() => {
                if (action === "localLogout") return clearAccountDrafts("clear-owner");
                window.dispatchEvent(Object.assign(new window.Event("storage"), { key: epochKey("clear-owner") }));
            });
            expect(draft.revoked).toBe(true);
            expect(draft.current).toBeUndefined();
        } else {
            await ctx.actFlush(draft.clear);
            expect(draft.current).toBeUndefined();
        }
        expect(ctx.query(selector)).toBeNull();
    });
});

for (const change of ["edit", "switch", "prepare", "restore", "erase", "reading"]) test("pending composer rollback respects " + change, async () => {
    await withMounted(async (ctx) => {
        const result = Promise.withResolvers<boolean>();
        let aui!: ReturnType<typeof useAui>;
        let draft!: ReturnType<typeof useConversationDraft>;
        let submitted = false;
        let ownsComposer!: () => boolean;
        function Editor() {
            const [key, setKey] = useMentionState(0);
            const [command, setCommand] = useMentionState({ text: "", version: 0 });
            draft = useConversationDraft({
                accountId: "pending", conversationId: null, branchId: null, temporary: false,
                validateReference: () => true,
                onRestore: (text) => setCommand((c) => ({ text, version: c.version + 1 })),
            });
            useLayoutEffect(() => setKey((value) => value + 1), [draft.identity]);
            return <EscapeLayerProvider>
                <SearcherAssistantRuntimeProvider
                    isRunning={false} messages={[]} draftKey={key} draftCommand={command}
                    onDraftChange={draft.change} onAttachmentCountChange={draft.attachments}
                    onNewMessage={async (_, files, submission) => {
                        ownsComposer = submission.ownsComposer;
                        submitted = files?.[0]?.name === "original.png";
                        const settle = draft.capture(ownsComposer);
                        const ok = await result.promise;
                        settle(ok);
                        return ok;
                    }}
                >
                    <ThreadPrimitive.Root>
                        <ComposerHarness draftKey={key} onComposer={(api) => { aui = api; }} />
                    </ThreadPrimitive.Root>
                </SearcherAssistantRuntimeProvider>
            </EscapeLayerProvider>;
        }
        await ctx.render(<Editor />);
        await ctx.actFlush(() => aui.composer.addAttachment(makePngFile("original.png")));
        await ctx.actFlush(() => aui.composer.setText("original"));
        if (change === "prepare") {
            const wait = Promise.withResolvers<void>();
            const send = SearcherAttachmentAdapter.prototype.send;
            const spy = vi.spyOn(SearcherAttachmentAdapter.prototype, "send").mockImplementationOnce(
                async (attachment) => {
                    await wait.promise;
                    return send(attachment);
                },
            );
            try {
                await ctx.actFlush(() => { aui.composer.send(); });
                expect(spy).toHaveBeenCalledOnce();
                await ctx.actFlush(draft.newDraft);
                await ctx.actFlush(() => wait.resolve());
                expect(submitted).toBe(false);
                expect(aui.composer.getState().attachments).toHaveLength(0);
                expect(draft.alternatives[0]?.text).toBe("original");
            } finally {
                spy.mockRestore();
            }
            return;
        }
        await ctx.actFlush(() => { aui.composer.send(); });
        expect(submitted).toBe(true);
        if (change === "reading") {
            expect(ownsComposer()).toBe(true);
            const next = makePngFile("next.png");
            const { reader, finishRead } = holdImageRead(next);
            try {
                let adding!: Promise<void>;
                await ctx.actFlush(() => { adding = aui.composer.addAttachment(next); });
                expect(ownsComposer()).toBe(false);
                await ctx.actFlush(() => result.resolve(false));
                await ctx.actFlush(async () => { finishRead(); await adding; });
                expect(aui.composer.getState().attachments.map(item => item.name)).toEqual(["next.png"]);
                expect(aui.composer.getState().text).toBe("");
                expect(draft.missing).toBe(false);
                const original = draft.versions.find(record => record.text === "original");
                expect(original?.attachments).toBe(true);
                expect(draft.current?.text).toBe("");
                await ctx.actFlush(() => draft.choose(original!));
                expect(aui.composer.getState().text).toBe("original");
                expect(aui.composer.getState().attachments).toHaveLength(0);
                expect(draft.missing).toBe(true);
            } finally {
                reader.mockRestore();
            }
            return;
        }
        if (change === "erase") {
            await ctx.actFlush(() => aui.composer.setText("next"));
            await ctx.actFlush(() => aui.composer.setText(""));
            await ctx.actFlush(() => result.resolve(true));
            await ctx.render(null);
            await ctx.render(<Editor />);
            expect(draft.alternatives).toEqual([]);
            return;
        }
        if (change === "restore") {
            await ctx.actFlush(() => result.resolve(false));
            expect(aui.composer.getState().text).toBe("original");
            expect(aui.composer.getState().attachments[0]?.name).toBe("original.png");
            expect(draft.missing).toBe(false);
            return;
        }
        if (change === "switch") await ctx.actFlush(draft.newDraft);
        else await ctx.actFlush(() => aui.composer.setText("next"));
        await ctx.actFlush(() => result.resolve(false));
        expect(aui.composer.getState().text).toBe(change === "switch" ? "" : "next");
        expect(aui.composer.getState().attachments).toHaveLength(0);
        const records = change === "switch" ? draft.alternatives : draft.versions;
        expect(records.find((r) => r.text === "original")?.attachments).toBe(true);
    });
});

test("switching draft keys drops attachments even when the conversation stays new", async () => {
    await withMounted(async (ctx) => {
        let add!: (file: File) => Promise<void>;
        await ctx.render(renderComposer({ onReady: (c) => { add = c.addAttachment; } }));
        await ctx.actFlush(() => add(makePngFile("private.png")));
        const selector = 'button[aria-label="预览图片：private.png"]';
        ctx.mustQuery(selector);
        await ctx.render(renderComposer({ draftKey: 1 }));
        assertEquals(ctx.query(selector), null);
    });
});

test("SearcherComposer: restores compact form immediately after removing uploaded image and supports image preview", async () => {
    await withMounted(async (ctx) => {
        let controls: { addAttachment: (file: File) => Promise<void> } | null =
            null;
        let sendCalls = 0;

        await ctx.render(
            renderComposer({
                onReady: (c) => {
                    controls = c;
                },
                onNewMessage: () => {
                    sendCalls++;
                    return Promise.resolve(true);
                },
            }),
        );
        await ctx.actFlush(() => {}, 20);

        const surface = ctx.mustQuery<HTMLElement>(
            ".ask-composer-surface",
            ctx.host,
        );
        assertEquals(surface.getAttribute("data-composer-compact"), "true");

        // Focus inside composer (simulates clicking attach button or typing)
        const textarea = ctx.mustQuery<HTMLTextAreaElement>(
            ".ask-composer__textarea",
            ctx.host,
        );
        await ctx.actFlush(() => {
            textarea.focus();
        }, 10);

        // Add image attachment -> expands
        await ctx.actFlush(async () => {
            await controls?.addAttachment(makePngFile("miku.png"));
        }, 40);
        assertEquals(surface.getAttribute("data-composer-compact"), null);

        // Clicking the image chip preview button opens ImagePreviewDialog
        const previewBtn = ctx.mustQuery<HTMLButtonElement>(
            'button[aria-label="预览图片：miku.png"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            previewBtn.click();
        }, 20);
        const lightbox = document.querySelector(
            ".ask-image-lightbox",
        ) as HTMLElement | null;
        assertEquals(Boolean(lightbox), true);
        assertStringIncludes(lightbox?.textContent ?? "", "miku.png");

        // Close preview via Escape
        await ctx.actFlush(() => {
            document.dispatchEvent(
                new ctx.env.win.KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                }) as unknown as Event,
            );
        }, 20);
        assertEquals(document.querySelector(".ask-image-lightbox"), null);

        // Focus remove button and click it -> chip unmounts, composer MUST immediately restore compact form
        const removeBtn = ctx.mustQuery<HTMLButtonElement>(
            'button[aria-label="移除附件"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            removeBtn.focus();
            removeBtn.click();
        }, 30);

        assertEquals(surface.getAttribute("data-composer-compact"), "true");
        assertEquals(sendCalls, 0);
    });
});

test("SearcherComposer: renders only the current draft’s structured document references", async () => {
    await withMounted(async (ctx) => {
        const noteA: MentionedNoteItem = {
            id: "note-a",
            displayTitle: "旧笔记",
        };
        const noteB: MentionedNoteItem = {
            id: "note-b",
            version: 3,
            start: 0,
            end: 6200,
            displayTitle: "新带入笔记",
        };

        await ctx.render(
            renderComposer({
                draftKey: 1,
                mentionCommand: { note: noteA, version: 1 },
            }),
        );
        await ctx.actFlush(() => {}, 20);

        const surface = () =>
            ctx.mustQuery<HTMLElement>(".ask-composer-surface", ctx.host);
        assertEquals(surface().getAttribute("data-composer-compact"), null);
        assertStringIncludes(ctx.host.textContent ?? "", "旧笔记");

        // Removing the note immediately restores compact form
        const removeNoteBtn = ctx.mustQuery<HTMLButtonElement>(
            'button[aria-label="移除引用文档：旧笔记"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            removeNoteBtn.click();
        }, 20);
        assertEquals(surface().getAttribute("data-composer-compact"), "true");

        // Re-add noteA, then switch draftKey together with a new mentionCommand (like AskPage handoff)
        await ctx.render(
            renderComposer({
                draftKey: 1,
                mentionCommand: { note: noteA, version: 2 },
            }),
        );
        await ctx.actFlush(() => {}, 20);
        assertStringIncludes(ctx.host.textContent ?? "", "旧笔记");

        await ctx.render(
            renderComposer({
                draftKey: 2,
                mentionCommand: { note: noteB, version: 3 },
            }),
        );
        await ctx.actFlush(() => {}, 20);
        assertEquals(ctx.host.textContent?.includes("旧笔记"), false);
        assertStringIncludes(ctx.host.textContent ?? "", "选区 1–6200 · v3 · 新带入笔记");
        assertEquals(surface().getAttribute("data-composer-compact"), null);

        // Switching to a fresh conversation without mentionCommand resets back to compact
        await ctx.render(
            renderComposer({
                draftKey: 3,
            }),
        );
        await ctx.actFlush(() => {}, 20);
        assertEquals(ctx.host.textContent?.includes("新带入笔记"), false);
        assertEquals(surface().getAttribute("data-composer-compact"), "true");
    });
});

test("SearcherComposer: shows processing chip and disables send while parsing a document, then swaps cleanly", async () => {
    await withMounted(async (ctx) => {
        let controls: { addAttachment: (file: File) => Promise<void> } | null =
            null;
        let sendCalls = 0;

        await ctx.render(
            renderComposer({
                onReady: (c) => {
                    controls = c;
                },
                onNewMessage: () => {
                    sendCalls++;
                    return Promise.resolve(true);
                },
            }),
        );
        await ctx.actFlush(() => {}, 20);

        const surface = ctx.mustQuery<HTMLElement>(
            ".ask-composer-surface",
            ctx.host,
        );
        assertEquals(surface.getAttribute("data-composer-compact"), "true");

        // Hold FileReader.readAsArrayBuffer so we can inspect the in-flight "解析中…" state
        const origReadAsArrayBuffer = FileReader.prototype.readAsArrayBuffer;
        let releaseRead: (() => void) | null = null;
        const enc = (s: string) => new TextEncoder().encode(s);
        const docxBytes = fflate.zipSync({
            "[Content_Types].xml": enc(
                `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
            ),
            "_rels/.rels": enc(
                `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
            ),
            "word/document.xml": enc(
                `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>测试文档正文</w:t></w:r></w:p></w:body></w:document>`,
            ),
        });

        FileReader.prototype.readAsArrayBuffer = function () {
            releaseRead = () => {
                Object.defineProperty(this, "result", {
                    value: docxBytes.slice().buffer,
                    configurable: true,
                });
                this.onload?.(
                    new ProgressEvent(
                        "load",
                    ) as unknown as ProgressEvent<FileReader>,
                );
            };
        };

        try {
            let addPromise: Promise<void> | undefined;
            await ctx.actFlush(() => {
                addPromise = controls?.addAttachment(
                    new File([docxBytes.slice()], "report.docx", {
                        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    }),
                );
            }, 20);

            // Immediately expanded with "解析中…" chip and send disabled
            assertEquals(surface.getAttribute("data-composer-compact"), null);
            const processingChip = ctx.mustQuery<HTMLElement>(
                ".ask-composer__attachment-chip.is-processing",
                ctx.host,
            );
            assertStringIncludes(
                processingChip.textContent ?? "",
                "report.docx",
            );
            assertStringIncludes(processingChip.textContent ?? "", "解析中…");
            const sendBtn = ctx.mustQuery<HTMLButtonElement>(
                ".ask-composer__send-btn",
                ctx.host,
            );
            assertEquals(sendBtn.disabled, false);
            assertEquals(sendBtn.getAttribute("aria-disabled"), "true");
            assertEquals(sendBtn.hasAttribute("data-disabled"), true);
            await ctx.actFlush(() => {
                sendBtn.click();
            }, 10);
            assertEquals(sendCalls, 0);

            // Release read -> resolves into final ready chip and clears processing state
            await ctx.actFlush(async () => {
                releaseRead?.();
                await addPromise;
            }, 60);

            assertEquals(
                ctx.host.querySelector(
                    ".ask-composer__attachment-chip.is-processing",
                ),
                null,
            );
            assertStringIncludes(ctx.host.textContent ?? "", "report.docx");
        } finally {
            FileReader.prototype.readAsArrayBuffer = origReadAsArrayBuffer;
        }
    });
});

test("SearcherComposer: gates document parser preload behind explicit attachment intent", async () => {
    const source = await readFile(
        new URL("./SearcherComposer.tsx", import.meta.url),
        "utf8",
    );
    assertEquals(source.includes("shouldIdlePreloadDocumentParser"), false);
    assertEquals(source.includes("requestIdleCallback"), false);
    assertEquals(
        /on(?:MouseEnter|Focus)=\{[\s\S]{0,120}?preloadDocumentParser/.test(
            source,
        ),
        false,
    );
    // Explicit intent call sites remain wired (onDragEnter, handleDrop, onClick).
    const matches = source.match(/preloadDocumentParser\(\)/g) ?? [];
    assertEquals(matches.length, 3);
});

test("SearcherComposer: respects effective reasoning capability and differentiates external webSearch tool hint", async () => {
    const failedReasoningModel: AiModelDto = {
        ...TEST_MODEL,
        id: "m-plain",
        modelId: "plain-model",
        supportsTools: false,
        supportsReasoning: true,
        reasoningEfforts: ["low", "high"],
        defaultReasoningEffort: "high",
        nativeWebSearchMode: "disabled",
        capabilityStates: {
            chat: { declared: true, effective: true, automatic: true, status: "passed" },
            reasoning: { declared: true, effective: false, automatic: false, status: "failed" },
            vision: { declared: false, effective: false, automatic: false, status: "unverified" },
            tools: { declared: false, effective: false, automatic: false, status: "unverified" },
            nativeWebSearch: { declared: false, effective: false, automatic: false, status: "unverified" },
            imageGeneration: { declared: false, effective: false, automatic: false, status: "unverified" },
            imageEditing: { declared: false, effective: false, automatic: false, status: "unverified" },
        },
    };
    const renderWithExternal = async (externalConfigured: boolean) => {
        let text = "";
        let hasReasoningTrigger = false;
        await withMounted(async ({ render, actFlush, mustQuery, query }) => {
            await render(
                <EscapeLayerProvider>
                    <SearcherAssistantRuntimeProvider
                        messages={[]}
                        isRunning={false}
                        draftCommand={{ text: "", version: 0 }}
                        draftKey={0}
                        onDraftChange={() => {}}
                        onNewMessage={async () => true}
                    >
                        <SearcherComposer
                            models={[failedReasoningModel]}
                            modelOptions={[{ id: failedReasoningModel.id, label: failedReasoningModel.displayName, provider: "Test" }]}
                            selectedModelId={failedReasoningModel.id}
                            onSelectModel={() => {}}
                            generationConfig={{}}
                            onChangeGenerationConfig={() => {}}
                            supportsTools={false}
                            supportsNativeSearch={false}
                            toolsConfig={{ webSearch: externalConfigured }}
                            onChangeToolsConfig={() => {}}
                            capabilities={{
                                tools: { documents: true, apps: true, webSearch: externalConfigured },
                                webSearch: { externalConfigured, externalProvider: externalConfigured ? "searxng" : null, preferNative: true },
                            } as AiCapabilitiesDto}
                            layoutMode="adaptive"
                            draftKey={0}
                            mentions={[]}
                            onMentionsChange={() => {}}
                        />
                    </SearcherAssistantRuntimeProvider>
                </EscapeLayerProvider>,
            );
            hasReasoningTrigger = query(".ask-composer__reasoning-trigger") !== null;
            await actFlush(() => {
                mustQuery<HTMLButtonElement>('[data-ask-action="settings"]').click();
            }, 30);
            text = mustQuery(".ask-composer__tools-unavailable", document.body).textContent ?? "";
        });
        return { text, hasReasoningTrigger };
    };

    const withExt = await renderWithExternal(true);
    assertEquals(withExt.hasReasoningTrigger, false);
    assertEquals(withExt.text, "当前模型不支持文档、应用等工具");

    const withoutExt = await renderWithExternal(false);
    assertEquals(withoutExt.hasReasoningTrigger, false);
    assertEquals(withoutExt.text, "当前模型不支持工具");
});

test("SearcherComposer: shows tool-unavailable hint for native-search-only model and uses turnTools for Gemini conflict", async () => {
    const { useImageWorkspace } = await import("./useImageWorkspace.ts");
    const nativeOnly: AiModelDto = {
        ...TEST_MODEL,
        id: "m-native",
        modelId: "native-only",
        supportsTools: false,
        nativeWebSearchMode: "gemini_native",
    };
    function Probe() {
        const studio = useImageWorkspace("test");
        return (
            <SearcherComposer
                models={[nativeOnly]}
                modelOptions={[{ id: nativeOnly.id, label: nativeOnly.displayName, provider: "Test" }]}
                selectedModelId={nativeOnly.id}
                onSelectModel={() => {}}
                generationConfig={{}}
                onChangeGenerationConfig={() => {}}
                supportsTools={false}
                supportsNativeSearch={true}
                toolsConfig={{ documents: true, webSearch: true }}
                onChangeToolsConfig={() => {}}
                session={{
                    turnTools: { documents: false, webSearch: true },
                    choice: { saving: false, value: {}, inherit: () => {} },
                    studio,
                    tasks: { tasks: [], revokedImageIds: new Set(), recoveringImageIds: new Set() },
                    feedback: { messages: {}, channel: { report: () => {} } },
                    editor: { checking: false, missingBackground: false, referenceError: "", selection: {}, draft: { canUndoClear: false, failed: false, invalid: false, missing: false, versions: [], alternatives: [] } },
                    spaces: { loading: false, epoch: 0 },
                    messages: [],
                    setVision: () => {},
                    delivery: { build: () => ({ message: "" }), preview: () => {}, disabled: false, busy: false },
                    view: { side: null, leaf: null, refresh: () => Promise.resolve() },
                    historyEnabled: true,
                    saveDefaults: () => Promise.resolve(),
                } as never}
                capabilities={{
                    tools: { documents: true, apps: true, webSearch: false },
                    webSearch: { externalConfigured: false, externalProvider: null, preferNative: true },
                } as AiCapabilitiesDto}
                layoutMode="adaptive"
                draftKey={0}
                mentions={[]}
                onMentionsChange={() => {}}
            />
        );
    }
    await withMounted(async ({ render, actFlush, mustQuery, query }) => {
        await render(
            <EscapeLayerProvider>
                <SearcherAssistantRuntimeProvider
                    messages={[]}
                    isRunning={false}
                    draftCommand={{ text: "", version: 0 }}
                    draftKey={0}
                    onDraftChange={() => {}}
                    onNewMessage={async () => true}
                >
                    <Probe />
                </SearcherAssistantRuntimeProvider>
            </EscapeLayerProvider>,
        );
        await actFlush(() => {
            mustQuery<HTMLButtonElement>('[data-ask-action="settings"]').click();
        }, 30);
        const notices = Array.from(document.body.querySelectorAll(".ask-composer__tools-unavailable")).map(
            (el) => el.textContent?.trim() ?? "",
        );
        assertEquals(notices, ["当前模型不支持文档、应用等工具"]);
        assertEquals(query(".ask-composer__tools-unavailable:nth-of-type(2)", document.body), null);
    });
});
