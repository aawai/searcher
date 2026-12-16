import type { MilkdownPlugin } from "@milkdown/ctx";
import { $node, $prose, $remark } from "@milkdown/utils";
import {
    EditorState,
    Plugin,
    PluginKey,
    type SelectionBookmark,
    TextSelection,
    type Transaction,
} from "@milkdown/prose/state";
import {
    Decoration,
    DecorationSet,
    type EditorView,
    type NodeView,
} from "@milkdown/prose/view";
import { type Node as ProseNode, Slice } from "@milkdown/prose/model";

import type { MarkdownEditorHandle } from "../markdown-editor/types.ts";
import { originMetaKey } from "../markdown-editor/runtime.ts";
import { taskListControls } from "../markdown-editor/extensions/task-list.ts";

export const EXACT_PAGEBREAK = "<!-- pagebreak -->";
export const VALID_IMAGE_MIME_TYPES: Record<string, true> = {
    "image/png": true,
    "image/jpeg": true,
    "image/webp": true,
};
export const MAX_DOCUMENT_ASSET_BYTES = 10 * 1024 * 1024; // 10 MiB limit

export interface DocumentExtensionOptions {
    documentId: string;
    onUpload: (file: File) => Promise<string>;
    onError: (message: string) => void;
    onToolbarStateChange?: (view: EditorView) => void;
}

interface MdastNode {
    type: string;
    value?: string;
    children?: MdastNode[];
}

const isExactPageBreakNode = (node: MdastNode): boolean =>
    (node.type === "html" && node.value === EXACT_PAGEBREAK) ||
    (node.type === "paragraph" &&
        Array.isArray(node.children) &&
        node.children.length === 1 &&
        node.children[0].type === "html" &&
        node.children[0].value === EXACT_PAGEBREAK);

/** Remark plugin converting exact `<!-- pagebreak -->` comments into semantic AST nodes. */
export const remarkPageBreakPlugin = $remark(
    "remarkPageBreak",
    () => () => (tree: unknown) => {
        if (
            typeof tree !== "object" || tree === null || !("type" in tree) ||
            !Array.isArray((tree as MdastNode).children)
        ) return;
        const root = tree as MdastNode;
        root.children = root.children!.map((child) =>
            isExactPageBreakNode(child) ? { type: "pagebreak" } : child
        );
    },
);

/** Custom Milkdown/ProseMirror atomic block node for PageBreak. */
export const pagebreakNode = $node("pagebreak", () => ({
    group: "block",
    atom: true,
    selectable: true,
    draggable: false,
    parseDOM: [{ tag: "div[data-pagebreak]" }],
    toDOM: () => [
        "div",
        {
            "data-pagebreak": "true",
            class: "document-pagebreak-node pagebreak-node milkdown-pagebreak",
            contenteditable: "false",
        },
        [
            "span",
            { class: "milkdown-pagebreak-separator" },
            "──────── 分页符 ────────",
        ],
    ],
    parseMarkdown: {
        match: ({ type }) => type === "pagebreak",
        runner: (state, _, type) => {
            state.addNode(type);
        },
    },
    toMarkdown: {
        match: (node) => node.type.name === "pagebreak",
        runner: (state) => {
            state.addNode("html", undefined, EXACT_PAGEBREAK);
        },
    },
}));

/** Appends an empty paragraph whenever a pagebreak is the terminal block node. */
export const trailingPageBreakNormalizerPlugin = $prose(() =>
    new Plugin({
        key: new PluginKey("trailingPageBreakNormalizer"),
        view(view) {
            queueMicrotask(() => {
                if (
                    view.isDestroyed ||
                    view.state.doc.lastChild?.type.name !== "pagebreak"
                ) return;
                view.dispatch(
                    view.state.tr
                        .setMeta(originMetaKey, "normalization")
                        .setMeta("addToHistory", false),
                );
            });
            return {};
        },
        appendTransaction(
            _trs: readonly Transaction[],
            _oldState: EditorState,
            newState: EditorState,
        ) {
            const { doc, schema } = newState;
            if (doc.lastChild?.type.name !== "pagebreak") return null;
            return newState.tr
                .insert(doc.content.size, schema.nodes.paragraph.create())
                .setMeta(originMetaKey, "normalization")
                .setMeta("addToHistory", false);
        },
    })
);

function createDocumentToolbarStatePlugin(
    onToolbarStateChange: (view: EditorView) => void,
): MilkdownPlugin {
    return $prose(() =>
        new Plugin({
            view(view) {
                onToolbarStateChange(view);
                return {
                    update(view, prev) {
                        if (
                            view.state.selection.eq(prev.selection) &&
                            view.state.doc.eq(prev.doc) &&
                            view.state.storedMarks === prev.storedMarks
                        ) return;
                        onToolbarStateChange(view);
                    },
                };
            },
        })
    );
}

/** Resolves `asset://<assetId>` to the authenticated owner endpoint while allowing external URLs. */
export function resolveDocumentImageSrc(
    src: string,
    documentId: string,
): string {
    if (!src || typeof src !== "string") return "";
    const trimmed = src.trim();
    if (!trimmed.startsWith("asset://")) return trimmed;
    const assetId = trimmed.slice("asset://".length).trim();
    if (
        assetId.length === 0 ||
        assetId.includes("..") ||
        !/^[a-zA-Z0-9_.-]+$/.test(assetId)
    ) return "";
    return `/api/documents/${encodeURIComponent(documentId)}/assets/${
        encodeURIComponent(assetId)
    }`;
}

/** Custom ProseMirror NodeView preserving canonical `asset://` attributes. */
export class DocumentImageView implements NodeView {
    readonly dom: HTMLElement;
    private readonly img: HTMLImageElement;
    private readonly documentId: string;

    constructor(
        node: ProseNode,
        _view: EditorView,
        _getPos: () => number | undefined,
        documentId: string,
    ) {
        this.documentId = documentId;
        this.img = document.createElement("img");
        this.img.className = "milkdown-image document-image";
        this.updateAttributes(node);
        this.dom = this.img;
    }

    private updateAttributes(node: ProseNode): void {
        const rawSrc = typeof node.attrs.src === "string" ? node.attrs.src : "";
        this.img.src = resolveDocumentImageSrc(rawSrc, this.documentId);
        this.img.alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
        if (
            typeof node.attrs.title === "string" && node.attrs.title.length > 0
        ) this.img.title = node.attrs.title;
        else this.img.removeAttribute("title");
        this.img.setAttribute("data-canonical-src", rawSrc);
        this.img.setAttribute("contenteditable", "false");
        this.img.setAttribute("loading", "lazy");
    }

    update(node: ProseNode): boolean {
        if (node.type.name !== "image") return false;
        this.updateAttributes(node);
        return true;
    }

    selectNode(): void {
        this.img.classList.add("ProseMirror-selectednode");
    }

    deselectNode(): void {
        this.img.classList.remove("ProseMirror-selectednode");
    }
}

export function createDocumentImageNodeViewPlugin(
    documentId: string | (() => string),
): MilkdownPlugin {
    return $prose(() =>
        new Plugin({
            key: new PluginKey("documentImageNodeView"),
            props: {
                nodeViews: {
                    image: (node, view, getPos) =>
                        new DocumentImageView(
                            node,
                            view,
                            getPos,
                            typeof documentId === "function"
                                ? documentId()
                                : documentId,
                        ),
                },
            },
        })
    );
}

interface TrackedUpload {
    id: string;
    documentId: string;
    bookmark: SelectionBookmark;
}

const imageUploadTrackerKey = new PluginKey<TrackedUpload[]>(
    "documentImageUploadTracker",
);

const isEditorDead = (view: EditorView): boolean =>
    !view.dom ||
    ("isDestroyed" in view && Boolean(view.isDestroyed)) ||
    (typeof view.dom.isConnected === "boolean" && !view.dom.isConnected);

const clampRange = (docSize: number, from: number, to: number) => {
    const clampedFrom = Math.max(0, Math.min(docSize, from));
    return {
        from: clampedFrom,
        to: Math.max(clampedFrom, Math.min(docSize, to)),
    };
};

function insertCanonicalImageNode(
    view: EditorView,
    from: number,
    to: number,
    canonicalSrc: string,
    altText: string,
    metaToRemove?: string,
): void {
    const { schema } = view.state;
    const imageType = schema.nodes.image;
    if (!imageType) return;

    const img = imageType.create({
        src: canonicalSrc,
        alt: altText,
        title: "",
    });
    const tr = view.state.tr;
    if (metaToRemove) {
        tr.setMeta(imageUploadTrackerKey, { type: "remove", id: metaToRemove });
    }
    const range = clampRange(tr.doc.content.size, from, to);
    const $pos = tr.doc.resolve(range.from);
    if ($pos.parent.inlineContent) {
        tr.replaceWith(range.from, range.to, img);
    } else {
        const paragraphType = schema.nodes.paragraph;
        tr.insert(
            range.from,
            paragraphType ? paragraphType.create(null, img) : img,
        );
    }
    tr.scrollIntoView();
    view.dispatch(tr);
}

async function uploadAndInsertFile(
    view: EditorView,
    file: File,
    initialFrom: number,
    initialTo: number,
    options: DocumentExtensionOptions,
): Promise<boolean> {
    if (!VALID_IMAGE_MIME_TYPES[file.type]) {
        options.onError("仅支持 PNG、JPEG、WebP 图片");
        return false;
    }
    if (file.size > MAX_DOCUMENT_ASSET_BYTES) {
        options.onError("图片不能超过 10 MB");
        return false;
    }
    if (isEditorDead(view)) return false;

    const doc = view.state.doc;
    const range = clampRange(doc.content.size, initialFrom, initialTo);
    const bookmark = TextSelection.create(doc, range.from, range.to)
        .getBookmark();
    const uploadId = `upload_${Date.now()}_${
        Math.random().toString(36).slice(2, 9)
    }`;

    view.dispatch(
        view.state.tr.setMeta(imageUploadTrackerKey, {
            type: "add",
            item: { id: uploadId, documentId: options.documentId, bookmark },
        }),
    );

    let assetId: string;
    try {
        assetId = await options.onUpload(file);
    } catch (err) {
        if (!isEditorDead(view)) {
            view.dispatch(
                view.state.tr.setMeta(imageUploadTrackerKey, {
                    type: "remove",
                    id: uploadId,
                }),
            );
        }
        options.onError(err instanceof Error ? err.message : "图片上传失败");
        return false;
    }

    if (isEditorDead(view)) return false;

    const tracked = (imageUploadTrackerKey.getState(view.state) ?? []).find(
        (u) => u.id === uploadId,
    );
    if (tracked && tracked.documentId !== options.documentId) return false;

    const resolved = tracked
        ? tracked.bookmark.resolve(view.state.doc)
        : view.state.selection;
    const canonicalSrc = assetId.startsWith("asset://")
        ? assetId
        : `asset://${assetId}`;
    const altText = file.name ? file.name.replace(/\.[^/.]+$/, "") : "";
    insertCanonicalImageNode(
        view,
        resolved.from,
        resolved.to,
        canonicalSrc,
        altText,
        uploadId,
    );
    return true;
}

function handleTransferredImages(
    view: EditorView,
    event: Event,
    fileList: FileList | null | undefined,
    from: number,
    to: number,
    options: DocumentExtensionOptions,
): boolean {
    const images = Array.from(fileList ?? []).filter((f) =>
        f.type.startsWith("image/")
    );
    if (images.length === 0) return false;
    event.preventDefault();
    for (const file of images) {
        void uploadAndInsertFile(view, file, from, to, options);
    }
    return true;
}

export function createDocumentImageUploadPlugin(
    options: DocumentExtensionOptions,
): MilkdownPlugin {
    return $prose(() =>
        new Plugin<TrackedUpload[]>({
            key: imageUploadTrackerKey,
            state: {
                init: () => [],
                apply(tr, value) {
                    const meta = tr.getMeta(imageUploadTrackerKey) as
                        | { type: "add"; item: TrackedUpload }
                        | { type: "remove"; id: string }
                        | undefined;
                    let list = meta?.type === "add"
                        ? [...value, meta.item]
                        : meta?.type === "remove"
                        ? value.filter((u) => u.id !== meta.id)
                        : value;
                    if (tr.docChanged) {
                        list = list.map((u) => ({
                            ...u,
                            bookmark: u.bookmark.map(tr.mapping),
                        }));
                    }
                    return list;
                },
            },
            props: {
                handlePaste: (view, event) =>
                    handleTransferredImages(
                        view,
                        event,
                        event.clipboardData?.files,
                        view.state.selection.from,
                        view.state.selection.to,
                        options,
                    ),
                handleDrop: (view, event, _slice, moved) => {
                    if (moved) return false;
                    const pos = view.posAtCoords({
                        left: event.clientX,
                        top: event.clientY,
                    })?.pos ?? view.state.selection.from;
                    return handleTransferredImages(
                        view,
                        event,
                        event.dataTransfer?.files,
                        pos,
                        pos,
                        options,
                    );
                },
            },
        })
    );
}

/** Public programmatic image upload helper for UI toolbar button or file picker. */
export async function uploadAndInsertDocumentImage(
    handle: MarkdownEditorHandle,
    file: File,
    options: DocumentExtensionOptions,
): Promise<boolean> {
    if (!handle?.view || isEditorDead(handle.view)) return false;
    const { from, to } = handle.view.state.selection;
    return await uploadAndInsertFile(handle.view, file, from, to, options);
}

export interface AiSelectionHighlightRange {
    from: number;
    to: number;
}

export const aiSelectionHighlightKey = new PluginKey<
    AiSelectionHighlightRange | null
>("aiSelectionHighlight");

/** Keeps a subtle visual highlight on the locked AI target selection while editor focus moves to the AI panel. */
export function createAiSelectionHighlightPlugin(): MilkdownPlugin {
    return $prose(() =>
        new Plugin<AiSelectionHighlightRange | null>({
            key: aiSelectionHighlightKey,
            state: {
                init: () => null,
                apply(tr, value) {
                    const meta = tr.getMeta(aiSelectionHighlightKey) as
                        | AiSelectionHighlightRange
                        | null
                        | undefined;
                    if (meta !== undefined) return meta;
                    if (tr.docChanged) return null;
                    return value;
                },
            },
            props: {
                decorations(state) {
                    const range = aiSelectionHighlightKey.getState(state);
                    if (!range) return null;
                    const docSize = state.doc.content.size;
                    if (range.from < 0 || range.from >= range.to || range.to > docSize) {
                        return null;
                    }
                    return DecorationSet.create(state.doc, [
                        Decoration.inline(range.from, range.to, {
                            class: "document-ai-locked-selection",
                        }),
                    ]);
                },
            },
        })
    );
}

/** Updates or clears the locked AI selection highlight without polluting undo history. */
export function setAiSelectionHighlight(
    handle: MarkdownEditorHandle | null | undefined,
    range: AiSelectionHighlightRange | null,
): void {
    if (!handle?.view || isEditorDead(handle.view)) return;
    handle.view.dispatch(
        handle.view.state.tr
            .setMeta(aiSelectionHighlightKey, range)
            .setMeta("addToHistory", false),
    );
}

function parseMarkdownToSlice(
    handle: MarkdownEditorHandle,
    markdown: string,
    forceClosedBlocks = false,
): Slice | null {
    const parsedDoc = handle.parseMarkdown(markdown);
    if (!parsedDoc || parsedDoc.content.size === 0) return null;
    const isSingleParagraph = parsedDoc.childCount === 1 &&
        parsedDoc.firstChild?.type.name === "paragraph";
    const hasContent = parsedDoc.textContent.length > 0 ||
        !isSingleParagraph ||
        (parsedDoc.firstChild?.childCount ?? 0) > 0;
    if (!hasContent && markdown.length > 0) return null;
    return !forceClosedBlocks && isSingleParagraph
        ? Slice.maxOpen(parsedDoc.content)
        : new Slice(parsedDoc.content, 0, 0);
}

/**
 * Replaces `[from, to]` in a rich Milkdown editor with parsed Markdown nodes in a
 * single ProseMirror transaction so Mod+Z reverts the entire AI replacement at once.
 * Uses `Slice.maxOpen` for single-paragraph inline replacements and a closed block
 * slice for multi-block / non-paragraph replacements, falling back to plain text on
 * any parse or transaction error.
 */
export function replaceSelectionWithMarkdown(
    handle: MarkdownEditorHandle,
    from: number,
    to: number,
    markdown: string,
): boolean {
    if (!handle?.view || isEditorDead(handle.view)) return false;
    const { view } = handle;
    const docSize = view.state.doc.content.size;
    if (from < 0 || from >= to || to > docSize) return false;

    try {
        const slice = parseMarkdownToSlice(handle, markdown);
        if (slice) {
            const tr = view.state.tr
                .replaceRange(from, to, slice)
                .scrollIntoView();
            view.dispatch(tr);
            return true;
        }
    } catch {
        // Fall through to plain-text replacement in a single transaction.
    }

    view.dispatch(
        view.state.tr.insertText(markdown, from, to).scrollIntoView(),
    );
    return true;
}

/**
 * Inserts parsed Markdown at `pos` in a single ProseMirror transaction (Mod+Z undoable).
 */
export function insertMarkdownAtPosition(
    handle: MarkdownEditorHandle,
    pos: number,
    markdown: string,
): boolean {
    if (!handle?.view || isEditorDead(handle.view)) return false;
    const { view } = handle;
    const docSize = view.state.doc.content.size;
    if (pos < 0 || pos > docSize) return false;

    try {
        const slice = parseMarkdownToSlice(handle, markdown);
        if (slice) {
            const tr = view.state.tr
                .replaceRange(pos, pos, slice)
                .scrollIntoView();
            view.dispatch(tr);
            return true;
        }
    } catch {
        // Fall through to plain-text insertion in a single transaction.
    }

    view.dispatch(
        view.state.tr.insertText(markdown, pos, pos).scrollIntoView(),
    );
    return true;
}

/**
 * Inserts parsed Markdown as closed block(s) immediately after the top-level block
 * containing `toPos` (safe even when selection is inside a table, list, or code block).
 */
export function insertMarkdownAfterBlock(
    handle: MarkdownEditorHandle,
    toPos: number,
    markdown: string,
): boolean {
    if (!handle?.view || isEditorDead(handle.view)) return false;
    const { view } = handle;
    const docSize = view.state.doc.content.size;
    const safeTo = Math.max(0, Math.min(toPos, docSize));
    const $to = view.state.doc.resolve(safeTo);
    const insertPos = $to.depth >= 1 ? $to.after(1) : docSize;

    try {
        const slice = parseMarkdownToSlice(handle, markdown, true);
        if (slice) {
            const tr = view.state.tr
                .replaceRange(insertPos, insertPos, slice)
                .scrollIntoView();
            view.dispatch(tr);
            return true;
        }
    } catch {
        // Fall through to paragraph/plain-text insertion in a single transaction.
    }

    const paragraphType = view.state.schema.nodes.paragraph;
    if (paragraphType) {
        const para = paragraphType.create(
            null,
            markdown ? view.state.schema.text(markdown) : undefined,
        );
        view.dispatch(
            view.state.tr.insert(insertPos, para).scrollIntoView(),
        );
        return true;
    }

    view.dispatch(
        view.state.tr.insertText(markdown, safeTo, safeTo).scrollIntoView(),
    );
    return true;
}

/**
 * Appends parsed Markdown as closed block(s) at the end of the document in a single
 * ProseMirror transaction so Mod+Z undoes it cleanly without resetting editor history.
 */
export function appendMarkdownToEnd(
    handle: MarkdownEditorHandle,
    markdown: string,
): boolean {
    if (!handle?.view || isEditorDead(handle.view)) return false;
    const { view } = handle;
    const docSize = view.state.doc.content.size;
    const isEffectivelyEmpty = view.state.doc.childCount === 1 &&
        view.state.doc.firstChild?.type.name === "paragraph" &&
        view.state.doc.firstChild.content.size === 0;

    try {
        const slice = parseMarkdownToSlice(handle, markdown, true);
        if (slice) {
            const tr = isEffectivelyEmpty
                ? view.state.tr.replaceRange(0, docSize, slice).scrollIntoView()
                : view.state.tr.replaceRange(docSize, docSize, slice)
                    .scrollIntoView();
            view.dispatch(tr);
            return true;
        }
    } catch {
        // Fall through to paragraph/plain-text insertion.
    }

    const paragraphType = view.state.schema.nodes.paragraph;
    if (paragraphType) {
        const para = paragraphType.create(
            null,
            markdown ? view.state.schema.text(markdown) : undefined,
        );
        const tr = isEffectivelyEmpty
            ? view.state.tr.replaceRangeWith(0, docSize, para).scrollIntoView()
            : view.state.tr.insert(docSize, para).scrollIntoView();
        view.dispatch(tr);
        return true;
    }
    return false;
}

/** Inserts an atomic PageBreak block at current selection and ensures a trailing editable paragraph. */
export function insertDocumentPageBreak(handle: MarkdownEditorHandle): void {
    if (!handle?.view || isEditorDead(handle.view) || handle.view.composing) {
        return;
    }
    const { view } = handle;
    const { state, dispatch } = view;
    const pagebreakType = state.schema.nodes.pagebreak;
    if (!pagebreakType) return;

    const tr = state.tr.replaceSelectionWith(pagebreakType.create())
        .scrollIntoView();
    const insertedAtEnd = tr.doc.lastChild?.type.name === "pagebreak";
    dispatch(tr);

    if (!insertedAtEnd) return;
    const nextDoc = view.state.doc;
    if (nextDoc.lastChild?.type.name === "paragraph") {
        view.dispatch(
            view.state.tr.setSelection(
                TextSelection.create(nextDoc, nextDoc.content.size - 1),
            ),
        );
    } else if (nextDoc.lastChild?.type.name === "pagebreak") {
        const tr2 = view.state.tr.insert(
            nextDoc.content.size,
            state.schema.nodes.paragraph.create(),
        );
        dispatch(
            tr2.setSelection(
                TextSelection.create(tr2.doc, tr2.doc.content.size - 1),
            ),
        );
    }
}

export function createDocumentExtensions(
    options: DocumentExtensionOptions,
): MilkdownPlugin[] {
    return [
        taskListControls,
        ...remarkPageBreakPlugin,
        pagebreakNode,
        trailingPageBreakNormalizerPlugin,
        createDocumentImageNodeViewPlugin(() => options.documentId),
        createDocumentImageUploadPlugin(options),
        createAiSelectionHighlightPlugin(),
        ...(options.onToolbarStateChange
            ? [createDocumentToolbarStatePlugin(options.onToolbarStateChange)]
            : []),
    ];
}
