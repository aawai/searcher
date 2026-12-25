import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import * as fflate from "fflate";
import { ThreadPrimitive, useAui } from "@assistant-ui/react";
import type { AiModelDto } from "@shared/ai/types.ts";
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
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        0x00,
        0x00,
        0x00,
        0x0d,
    ]);
    return new File([pngBytes], name, { type: "image/png" });
}

function ComposerHarness({
    draftKey = 0,
    mentionCommand,
    onReady,
}: {
    draftKey?: number;
    mentionCommand?: { note: MentionedNoteItem; version: number };
    onReady?: (controls: { addAttachment: (file: File) => Promise<void> }) => void;
}) {
    const aui = useAui();
    onReady?.({
        addAttachment: (file: File) => aui.composer.addAttachment(file),
    });

    return (
        <SearcherComposer
            models={[TEST_MODEL]}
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
            toolsConfig={{}}
            onChangeToolsConfig={() => {}}
            capabilities={null}
            layoutMode="adaptive"
            draftKey={draftKey}
            mentionCommand={mentionCommand}
        />
    );
}

function renderComposer({
    draftKey = 0,
    mentionCommand,
    onReady,
    onNewMessage = () => Promise.resolve(true),
}: {
    draftKey?: number;
    mentionCommand?: { note: MentionedNoteItem; version: number };
    onReady?: (controls: { addAttachment: (file: File) => Promise<void> }) => void;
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
                        draftKey={draftKey}
                        mentionCommand={mentionCommand}
                        onReady={onReady}
                    />
                </ThreadPrimitive.Root>
            </SearcherAssistantRuntimeProvider>
        </EscapeLayerProvider>
    );
}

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
    });
});

test("SearcherComposer: resets mention state on draftKey change while preserving same-batch mentionCommand", async () => {
    await withMounted(async (ctx) => {
        const noteA: MentionedNoteItem = {
            id: "note-a",
            displayTitle: "旧笔记",
        };
        const noteB: MentionedNoteItem = {
            id: "note-b",
            displayTitle: "新带入笔记",
        };

        await ctx.render(
            renderComposer({
                draftKey: 1,
                mentionCommand: { note: noteA, version: 1 },
            }),
        );
        await ctx.actFlush(() => {}, 20);

        const surface = ctx.mustQuery<HTMLElement>(
            ".ask-composer-surface",
            ctx.host,
        );
        assertEquals(surface.getAttribute("data-composer-compact"), null);
        assertStringIncludes(ctx.host.textContent ?? "", "旧笔记");

        // Removing the note immediately restores compact form
        const removeNoteBtn = ctx.mustQuery<HTMLButtonElement>(
            'button[aria-label="移除引用文档：旧笔记"]',
            ctx.host,
        );
        await ctx.actFlush(() => {
            removeNoteBtn.click();
        }, 20);
        assertEquals(surface.getAttribute("data-composer-compact"), "true");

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
        assertStringIncludes(ctx.host.textContent ?? "", "新带入笔记");
        assertEquals(surface.getAttribute("data-composer-compact"), null);

        // Switching to a fresh conversation without mentionCommand resets back to compact
        await ctx.render(
            renderComposer({
                draftKey: 3,
                mentionCommand: { note: noteB, version: 3 },
            }),
        );
        await ctx.actFlush(() => {}, 20);
        assertEquals(ctx.host.textContent?.includes("新带入笔记"), false);
        assertEquals(surface.getAttribute("data-composer-compact"), "true");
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
                    new ProgressEvent("load") as unknown as ProgressEvent<
                        FileReader
                    >,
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
            assertStringIncludes(processingChip.textContent ?? "", "report.docx");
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
        new URL("./SearcherComposer.tsx", import.meta.url), "utf8");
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
