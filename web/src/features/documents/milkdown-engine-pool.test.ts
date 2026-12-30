import { test } from "vitest";
import type { DocumentAssetDto } from "@shared/documents.ts";
import { assert, assertEquals } from "@std/assert";
import { TextSelection } from "@milkdown/prose/state";
import { flushMicrotasks, withHappyDomRoot } from "../../testing/helpers.ts";
import { DEFAULT_PAPER_SETTINGS } from "./paper.ts";
import {
    MilkdownEnginePool,
    type PooledEngineBinding,
} from "./milkdown-engine-pool.ts";

function makeBinding(
    documentId: string,
    changes: string[] = [],
): PooledEngineBinding {
    return {
        getDocumentId: () => documentId,
        onChange: (event) => changes.push(`${documentId}:${event.markdown}`),
        onComposition: () => {},
        onUpload: () => Promise.resolve("asset-1"),
        onUploadAttachment: () => Promise.reject(new Error("unused")),
        getAssetMeta: () => undefined,
        onError: () => {},
        onToolbarStateChange: () => {},
        onKeyDown: () => false,
        onPaginationLayout: () => {},
    };
}

test.each(["next", "original"])("attachment paste cannot publish to a replacement binding for %s", (nextId) =>
    withHappyDomRoot(async ({ document }) => {
        const pool = new MilkdownEnginePool();
        const viewport = document.createElement("div");
        const mountPoint = document.createElement("div");
        viewport.appendChild(mountPoint);
        document.body.appendChild(viewport);
        const params = { userId: "u1", mountPoint, viewport, mode: "continuous" as const, paper: DEFAULT_PAPER_SETTINGS };
        const failed = Promise.withResolvers<never>();
        const success = Promise.withResolvers<DocumentAssetDto>();
        const errors: string[] = [];
        const uploads: string[] = [];
        try {
            const first = await pool.createAndAcquire({
                ...params, markdown: "first",
                binding: {
                    ...makeBinding("original"),
                    onUploadAttachment(file) {
                        uploads.push(file.name);
                        return file.name === "failed.pdf" ? failed.promise : success.promise;
                    },
                    onError: (message) => errors.push(message),
                },
            });
            assert(first);
            const { view } = first.editor;
            const files = ["failed.pdf", "success.pdf"].map((name) =>
                new File(["pdf"], name, { type: "application/pdf" })
            );
            const event = { clipboardData: { files }, preventDefault() {} } as unknown as ClipboardEvent;
            view.someProp("handlePaste", (paste) => paste(view, event, null as never, false));
            assertEquals(uploads, ["failed.pdf", "success.pdf"]);
            first.release();
            const next = await pool.createAndAcquire({
                ...params, markdown: "second",
                binding: { ...makeBinding(nextId), onError: (message) => errors.push(message) },
            });
            assert(next?.reused);
            const before = next.editor.getMarkdown();
            failed.reject(new Error("first upload failed"));
            success.resolve({
                documentId: "original", assetId: "stale", kind: "file", originalName: "success.pdf",
                byteSize: 3, mimeType: "application/pdf", sha256: "abc", createdAt: 1,
            });
            await flushMicrotasks();
            assertEquals(next.editor.getMarkdown(), before);
            assertEquals(errors, []);
            next.release();
        } finally {
            pool.destroyAll();
        }
    }, { url: "https://localhost:3000", raf: true }));

test("B05: heading IDs, selection and pagination never publish normalized Markdown", () =>
    withHappyDomRoot(
        async ({ document }) => {
            const pool = new MilkdownEnginePool();
            const viewport = document.createElement("div");
            const mountPoint = document.createElement("div");
            viewport.appendChild(mountPoint);
            document.body.appendChild(viewport);
            try {
                for (const sample of [
                    "正文",
                    "正文\n",
                    "一  \n二\n\n\n三",
                    "| A | B |\n| --- | --- |\n| 1 | 2 |",
                    "~~~ts\nconst a = 1;\n~~~",
                    "![图](asset://img-1)",
                    '[文档.pdf](asset://att-123 "attachment")',
                    "<!-- pagebreak -->",
                ]) {
                    const markdown = "## 标题\n\n" + sample;
                    for (const reused of [false, true]) {
                        const changes: string[] = [];
                        const handle = await pool.createAndAcquire({
                            userId: "u1",
                            mountPoint,
                            viewport,
                            markdown,
                            mode: "continuous",
                            paper: DEFAULT_PAPER_SETTINGS,
                            binding: makeBinding(
                                reused ? "next" : "doc",
                                changes,
                            ),
                        });
                        assert(handle);
                        assertEquals(handle.reused, reused);
                        const { editor, pagination } = handle;
                        const id = reused ? "next" : "doc";
                        if (sample.startsWith("![")) {
                            assertEquals(
                                mountPoint
                                    .querySelector("img[data-canonical-src]")
                                    ?.getAttribute("src"),
                                "/api/documents/" + id + "/assets/img-1",
                            );
                        }
                        const { view } = editor;
                        view.dispatch(
                            view.state.tr.setSelection(
                                TextSelection.create(view.state.doc, 2),
                            ),
                        );
                        pagination.setMode("page");
                        pagination.setMode("continuous");
                        assertEquals(editor.undo(), false);
                        assertEquals(editor.redo(), false);
                        assertEquals(changes, []);
                        view.dispatch(view.state.tr.insertText("测试"));
                        assertEquals(changes.length, 1);
                        assert(changes[0].includes("测试"));
                        assert(editor.undo());
                        assertEquals(changes.at(-1), id + ":" + markdown);
                        handle.release({ purge: reused });
                    }
                }
            } finally {
                pool.destroyAll();
            }
        },
        { url: "https://localhost:3000", raf: true },
    ));

test("MilkdownEnginePool: reuses engine across doc switches, resets undo history, and isolates users", () =>
    withHappyDomRoot(async ({ document }) => {
        const pool = new MilkdownEnginePool({ maxIdle: 1 });
        const viewportA = document.createElement("div");
        const mountA = document.createElement("div");
        viewportA.appendChild(mountA);
        document.body.appendChild(viewportA);

        const changesA: string[] = [];
        const handleA = await pool.createAndAcquire({
            userId: "u1",
            mountPoint: mountA,
            viewport: viewportA,
            markdown: "Doc A initial",
            mode: "continuous",
            paper: DEFAULT_PAPER_SETTINGS,
            binding: makeBinding("doc-a", changesA),
        });
        assert(handleA !== null);
        assertEquals(handleA.reused, false);

        // User edit creates an undo step on Doc A.
        const viewA = handleA.editor.view;
        viewA.dispatch(
            viewA.state.tr.insertText(" EDITEDA", viewA.state.doc.content.size - 1),
        );
        assert(handleA.editor.getMarkdown().includes("EDITEDA"));
        assert(changesA.length > 0);

        // Release Doc A -> engine stays idle in pool.
        handleA.release();
        assertEquals(pool.idleCount, 1);
        assertEquals(mountA.children.length, 0);

        // Switch to Doc B synchronously: same DOM host moves, undo history is reset.
        const viewportB = document.createElement("div");
        const mountB = document.createElement("div");
        viewportB.appendChild(mountB);
        document.body.appendChild(viewportB);

        const changesB: string[] = [];
        const handleB = pool.acquireSync({
            userId: "u1",
            mountPoint: mountB,
            viewport: viewportB,
            markdown: "Doc B initial",
            mode: "continuous",
            paper: DEFAULT_PAPER_SETTINGS,
            binding: makeBinding("doc-b", changesB),
        });
        assert(handleB !== null);
        assertEquals(handleB.reused, true);
        assertEquals(handleB.hostElement, handleA.hostElement);
        assertEquals(mountB.contains(handleB.hostElement), true);
        assertEquals(handleB.editor.getMarkdown().trim(), "Doc B initial");
        assertEquals(changesB.length, 0);
        assertEquals(changesA.length, 1);

        // Undo must NOT leak Doc A's text or history into Doc B.
        assertEquals(handleB.editor.undo(), false);
        assertEquals(handleB.editor.getMarkdown().trim(), "Doc B initial");

        // Switching continuous <-> page preserves undo history and cursor on the reused engine.
        const docB = handleB.editor.view.state.doc;
        handleB.editor.view.dispatch(
            handleB.editor.view.state.tr
                .setSelection(TextSelection.create(docB, docB.content.size - 1))
                .insertText(" TYPEDB"),
        );
        const cursorBefore = handleB.editor.view.state.selection.from;
        handleB.pagination.setMode("page");
        assertEquals(handleB.pagination.mode, "page");
        assertEquals(handleB.editor.view.state.selection.from, cursorBefore);
        handleB.pagination.setMode("continuous");
        assertEquals(handleB.editor.undo(), true);
        assertEquals(handleB.editor.getMarkdown().trim(), "Doc B initial");

        handleB.release();
        assertEquals(pool.idleCount, 1);

        // Switching user destroys the previous user's pooled engine.
        const viewportC = document.createElement("div");
        const mountC = document.createElement("div");
        viewportC.appendChild(mountC);
        document.body.appendChild(viewportC);
        assertEquals(pool.hasIdle("u2"), false);
        assertEquals(
            pool.acquireSync({
                userId: "u2",
                mountPoint: mountC,
                viewport: viewportC,
                markdown: "User 2 doc",
                mode: "continuous",
                paper: DEFAULT_PAPER_SETTINGS,
                binding: makeBinding("doc-u2"),
            }),
            null,
        );
        assertEquals(pool.idleCount, 0);

        // release({ purge: true }) destroys the engine instead of keeping it idle.
        const handleD = await pool.createAndAcquire({
            userId: "u2",
            mountPoint: mountC,
            viewport: viewportC,
            markdown: "Sensitive doc",
            mode: "continuous",
            paper: DEFAULT_PAPER_SETTINGS,
            binding: makeBinding("doc-secret"),
        });
        assert(handleD !== null);
        handleD.release({ purge: true });
        assertEquals(pool.idleCount, 0);

        // purgeIdle() drops any idle engine kept in the pool.
        const handleE = await pool.createAndAcquire({
            userId: "u2",
            mountPoint: mountC,
            viewport: viewportC,
            markdown: "Normal doc",
            mode: "continuous",
            paper: DEFAULT_PAPER_SETTINGS,
            binding: makeBinding("doc-normal"),
        });
        assert(handleE !== null);
        handleE.release();
        assertEquals(pool.idleCount, 1);
        pool.purgeIdle();
        assertEquals(pool.idleCount, 0);

        pool.destroyAll();
    }, { url: "https://localhost:3000", raf: true }));
