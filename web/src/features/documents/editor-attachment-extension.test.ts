import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { DocumentAssetDto } from "@shared/documents.ts";
import { flushMicrotasks, withHappyDomRoot } from "../../testing/helpers.ts";
import {
    createMarkdownEditor,
    type MarkdownEditorHandle,
} from "../markdown-editor/index.ts";
import {
    createDocumentExtensions,
    type DocumentExtensionOptions,
    insertMarkdownBlockAfterPos,
    renameDocumentAttachmentNode,
} from "./editor-extensions.ts";
import {
    attachmentUploadTrackerKey,
    findDocumentAttachmentPosByAssetId,
    insertAttachmentNodeAt,
    insertExistingDocumentAttachment,
    uploadAndInsertDocumentAttachment,
} from "./editor-attachment-extension.ts";
import {
    getCachedDocumentAsset,
    setCachedDocumentAsset,
} from "./document-attachments-api.ts";

function makeOptions(
    overrides: Partial<DocumentExtensionOptions> = {},
): DocumentExtensionOptions {
    return {
        documentId: "doc-att-1",
        onUpload: () => Promise.resolve("img-1"),
        getAssetMeta: (assetId) => getCachedDocumentAsset("doc-att-1", assetId),
        onUploadAttachment: (file) =>
            Promise.resolve({
                assetId: "att-uploaded-1",
                documentId: "doc-att-1",
                kind: "file",
                mimeType: "application/pdf",
                byteSize: file.size || 2048,
                sha256: "abc",
                originalName: file.name,
                createdAt: 1000,
            }),
        onError: () => {},
        ...overrides,
    };
}

function withEditor<T>(
    input: string,
    opts: Partial<DocumentExtensionOptions>,
    fn: (editor: MarkdownEditorHandle, root: HTMLElement) => Promise<T> | T,
): Promise<T> {
    return withHappyDomRoot(async ({ root }) => {
        const editor = await createMarkdownEditor(root, input, undefined, {
            plugins: createDocumentExtensions(makeOptions(opts)),
        });
        try {
            return await fn(editor, root);
        } finally {
            await editor.destroy();
        }
    });
}

Deno.test("editor-attachment: round-trips standalone attachment markdown and hydrates metadata cache", () => {
    const input = '前文。\n\n[Q4复盘.pdf](asset://att-123 "attachment")\n\n后文。';
    return withEditor(input, {}, (editor, root) => {
        const card = root.querySelector<HTMLElement>(
            '[data-notes-attachment-card="true"]',
        );
        assert(card, "Attachment card DOM must exist");
        assertEquals(card.getAttribute("data-asset-id"), "att-123");
        assertStringIncludes(card.textContent ?? "", "Q4复盘.pdf");

        const out = editor.getMarkdown();
        assertStringIncludes(out, '[Q4复盘.pdf](asset://att-123 "attachment")');

        // Metadata hydration via cache subscription
        const meta: DocumentAssetDto = {
            assetId: "att-123",
            documentId: "doc-att-1",
            kind: "file",
            mimeType: "application/pdf",
            byteSize: 2048,
            sha256: "x",
            originalName: "Q4复盘.pdf",
            createdAt: 1,
        };
        setCachedDocumentAsset(meta);
        assertStringIncludes(card.textContent ?? "", "2.0 KB");
    });
});

Deno.test("editor-attachment: rename updates node label and serializes cleanly", () => {
    const input = '[old.pdf](asset://att-1 "attachment")';
    return withEditor(input, {}, (editor) => {
        let cardPos = -1;
        editor.view.state.doc.forEach((node, offset) => {
            if (node.type.name === "document_attachment") cardPos = offset;
        });
        assert(cardPos >= 0);
        assertEquals(
            renameDocumentAttachmentNode(editor.view, cardPos, "新报告.pdf"),
            true,
        );
        assertStringIncludes(
            editor.getMarkdown(),
            '[新报告.pdf](asset://att-1 "attachment")',
        );
    });
});

Deno.test("editor-attachment: paste routes images and PDF attachments separately and tracks upload placeholder", () => {
    const uploadedImages: string[] = [];
    const uploadedFiles: string[] = [];
    let resolvePdf: ((a: DocumentAssetDto) => void) | null = null;
    const pdfPromise = new Promise<DocumentAssetDto>((resolve) => {
        resolvePdf = resolve;
    });

    return withEditor(
        "开头段落",
        {
            onUpload: (file) => {
                uploadedImages.push(file.name);
                return Promise.resolve("img-uuid");
            },
            onUploadAttachment: (file) => {
                uploadedFiles.push(file.name);
                return pdfPromise;
            },
        },
        async (editor) => {
            const img = new File([new Uint8Array([1, 2, 3])], "pic.png", {
                type: "image/png",
            });
            const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "spec.pdf", {
                type: "application/pdf",
            });
            const event = {
                clipboardData: { files: [img, pdf] },
                preventDefault: () => {},
            };
            const handled = editor.view.someProp("handlePaste", (f) =>
                f(
                    editor.view,
                    event as unknown as ClipboardEvent,
                    null as unknown as never,
                    false,
                ));
            assertEquals(handled, true);
            assertEquals(uploadedImages, ["pic.png"]);
            assertEquals(uploadedFiles, ["spec.pdf"]);
            assertEquals(
                (attachmentUploadTrackerKey.getState(editor.view.state) ?? []).length,
                1,
            );

            resolvePdf!({
                assetId: "pdf-99",
                documentId: "doc-att-1",
                kind: "file",
                mimeType: "application/pdf",
                byteSize: 4,
                sha256: "h",
                originalName: "spec.pdf",
                createdAt: 1,
            });
            await flushMicrotasks();
            await flushMicrotasks();
            assertEquals(
                (attachmentUploadTrackerKey.getState(editor.view.state) ?? []).length,
                0,
            );
            assertStringIncludes(
                editor.getMarkdown(),
                '[spec.pdf](asset://pdf-99 "attachment")',
            );
        },
    );
});

Deno.test("editor-attachment: insertMarkdownBlockAfterPos inserts extracted content right below card and undoes cleanly", () => {
    const input = '[spec.pdf](asset://att-1 "attachment")\n\n结尾段落。';
    return withEditor(input, {}, (editor) => {
        let cardPos = -1;
        editor.view.state.doc.forEach((node, offset) => {
            if (node.type.name === "document_attachment") cardPos = offset;
        });
        assert(cardPos >= 0);

        insertMarkdownBlockAfterPos(editor, cardPos, "## 提取标题\n\n提取正文内容");
        const md = editor.getMarkdown();
        const cardIdx = md.indexOf("asset://att-1");
        const extractedIdx = md.indexOf("提取标题");
        const endIdx = md.indexOf("结尾段落");
        assert(cardIdx < extractedIdx && extractedIdx < endIdx);

        editor.undo();
        assertEquals(editor.getMarkdown().includes("提取标题"), false);

        insertExistingDocumentAttachment(editor, {
            assetId: "att-2",
            originalName: "budget.xlsx",
        });
        assertStringIncludes(
            editor.getMarkdown(),
            '[budget.xlsx](asset://att-2 "attachment")',
        );
    });
});

Deno.test("editor-attachment: re-clicking an already selected card re-triggers toolbar sync", () => {
    let syncCount = 0;
    const input = '[spec.pdf](asset://att-1 "attachment")';
    return withEditor(
        input,
        {
            onToolbarStateChange: () => {
                syncCount++;
            },
        },
        (_editor, root) => {
            const card = root.querySelector<HTMLElement>(
                '[data-notes-attachment-card="true"]',
            );
            assert(card);
            const WinMouseEvent = card.ownerDocument.defaultView!.MouseEvent;
            const beforeFirst = syncCount;
            card.dispatchEvent(
                new WinMouseEvent("click", { button: 0, bubbles: true }),
            );
            const afterFirst = syncCount;
            assert(
                afterFirst > beforeFirst,
                "First click should trigger toolbar sync",
            );
            // Click the exact same already-selected card again
            card.dispatchEvent(
                new WinMouseEvent("click", { button: 0, bubbles: true }),
            );
            assert(
                syncCount > afterFirst,
                "Second click on active card must re-trigger toolbar sync",
            );
        },
    );
});

Deno.test("editor-attachment: insertAttachmentNodeAt inside nested empty list/blockquote/table cell preserves parent container", async () => {
    await withEditor(
        "- item\n- ",
        {},
        (editor) => {
            const { doc } = editor.view.state;
            let emptyPos = -1;
            doc.descendants((node, pos) => {
                if (
                    node.type.name === "paragraph" &&
                    node.content.size === 0
                ) {
                    emptyPos = pos + 1;
                }
            });
            assert(emptyPos >= 0);
            insertAttachmentNodeAt(editor.view, emptyPos, "att-list", "a.pdf");
            const md = editor.getMarkdown();
            assertStringIncludes(md, "item");
            assertStringIncludes(md, '[a.pdf](asset://att-list "attachment")');
        },
    );

    await withEditor(
        "| A | B |\n| --- | --- |\n| x |  |",
        {},
        (editor) => {
            const { doc } = editor.view.state;
            let emptyCellPos = -1;
            doc.descendants((node, pos) => {
                if (
                    node.type.name === "table_cell" &&
                    node.textContent.length === 0
                ) {
                    emptyCellPos = pos + 1;
                }
            });
            assert(emptyCellPos >= 0);
            insertAttachmentNodeAt(
                editor.view,
                emptyCellPos,
                "att-table",
                "t.pdf",
            );
            const md = editor.getMarkdown();
            assertStringIncludes(md, "| A | B |");
            assertStringIncludes(md, '[t.pdf](asset://att-table "attachment")');
        },
    );

    await withEditor(
        '![pic](https://example.com/a.png)',
        {},
        (editor) => {
            insertAttachmentNodeAt(editor.view, 1, "att-img", "i.pdf");
            const md = editor.getMarkdown();
            assertStringIncludes(md, "https://example.com/a.png");
            assertStringIncludes(md, '[i.pdf](asset://att-img "attachment")');
            assert(
                findDocumentAttachmentPosByAssetId(
                    editor.view.state.doc,
                    "att-img",
                ) !== null,
            );
        },
    );
});

Deno.test("editor-attachment: uploadAndInsertDocumentAttachment aborts when active document switches mid-upload", async () => {
    let activeDocId = "doc-att-1";
    let resolveUpload: ((a: DocumentAssetDto) => void) | null = null;
    const uploadPromise = new Promise<DocumentAssetDto>((resolve) => {
        resolveUpload = resolve;
    });

    await withEditor("正文", {}, async (editor) => {
        const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "x.pdf", {
            type: "application/pdf",
        });
        const pending = uploadAndInsertDocumentAttachment(
            editor.view,
            file,
            1,
            {
                getDocumentId: () => activeDocId,
                onUploadAttachment: () => uploadPromise,
                onError: () => {},
            },
        );
        // Simulate switching document while upload is in flight
        activeDocId = "doc-other";
        resolveUpload!({
            assetId: "att-stale",
            documentId: "doc-att-1",
            kind: "file",
            mimeType: "application/pdf",
            byteSize: 4,
            sha256: "h",
            originalName: "x.pdf",
            createdAt: 1,
        });
        const inserted = await pending;
        assertEquals(inserted, false);
        assertEquals(editor.getMarkdown().includes("att-stale"), false);
    });
});

Deno.test("editor-attachment: parseDOM rejects malicious data-asset-id values", async () => {
    await withEditor("正文", {}, (editor) => {
        const spec = editor.view.state.schema.nodes.document_attachment.spec;
        const rule = spec.parseDOM?.[0];
        assert(rule && typeof rule.getAttrs === "function");
        const doc = editor.view.dom.ownerDocument;
        const makeEl = (id: string) => {
            const el = doc.createElement("div");
            el.setAttribute("data-notes-attachment-card", "true");
            el.setAttribute("data-asset-id", id);
            el.setAttribute("data-asset-name", "a.pdf");
            return el;
        };
        assertEquals(rule.getAttrs(makeEl(".")), false);
        assertEquals(rule.getAttrs(makeEl("../../secret")), false);
        assertEquals(rule.getAttrs(makeEl("x) [bad](javascript:alert(1)")), false);
        assertEquals(rule.getAttrs(makeEl("att-valid_1.bin")), {
            assetId: "att-valid_1.bin",
            name: "a.pdf",
        });
    });
});
