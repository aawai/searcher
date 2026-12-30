import type { MilkdownPlugin } from "@milkdown/ctx";
import { $node, $prose, $remark } from "@milkdown/utils";
import {
    NodeSelection,
    Plugin,
    PluginKey,
    Selection,
    type SelectionBookmark,
} from "@milkdown/prose/state";
import { closeHistory } from "@milkdown/prose/history";
import {
    Decoration,
    DecorationSet,
    type EditorView,
    type NodeView,
} from "@milkdown/prose/view";
import type { Node as ProseNode } from "@milkdown/prose/model";
import {
    attachmentCategoryLabel,
    classifyAttachmentCategory,
    type DocumentAttachmentCategory,
    formatAssetBytes,
    isSafeDocumentAssetId,
} from "@shared/document-attachments.ts";
import type { DocumentAssetDto } from "@shared/documents.ts";
import type { MarkdownEditorHandle } from "../markdown-editor/types.ts";
import {
    buildDocumentAssetUrl,
    subscribeDocumentAssetCache,
    triggerDocumentAssetDownload,
} from "./document-attachments-api.ts";

export const ATTACHMENT_LINK_TITLE = "attachment";
export const overlaySyncTriggerKey = new PluginKey<number>(
    "documentOverlaySyncTrigger",
);

interface MdastNode {
    type: string;
    url?: string;
    title?: string | null;
    value?: string;
    children?: MdastNode[];
}

function extractText(node: MdastNode): string {
    if (node.type === "text" || node.type === "inlineCode") {
        return node.value ?? "";
    }
    if (Array.isArray(node.children)) {
        return node.children.map(extractText).join("");
    }
    return "";
}

function parseAttachmentParagraph(
    node: MdastNode,
): { assetId: string; name: string } | null {
    if (
        node.type !== "paragraph" ||
        !Array.isArray(node.children) ||
        node.children.length !== 1
    ) {
        return null;
    }
    const child = node.children[0];
    if (
        child.type !== "link" ||
        child.title !== ATTACHMENT_LINK_TITLE ||
        typeof child.url !== "string" ||
        !child.url.startsWith("asset://")
    ) {
        return null;
    }
    const assetId = child.url.slice("asset://".length).trim();
    if (!isSafeDocumentAssetId(assetId)) {
        return null;
    }
    const name = extractText(child).trim() || "未命名附件";
    return { assetId, name };
}

function walkAttachmentTransforms(node: MdastNode): void {
    if (!Array.isArray(node.children)) return;
    node.children = node.children.map((child) => {
        const parsed = parseAttachmentParagraph(child);
        if (parsed) {
            return {
                type: "documentAttachment",
                data: parsed,
            } as unknown as MdastNode;
        }
        walkAttachmentTransforms(child);
        return child;
    });
}

/** Remark plugin turning standalone `[name](asset://<id> "attachment")` paragraphs into block nodes. */
export const remarkDocumentAttachmentPlugin = $remark(
    "remarkDocumentAttachment",
    () => () => (tree: unknown) => {
        if (typeof tree !== "object" || tree === null) return;
        walkAttachmentTransforms(tree as MdastNode);
    },
);

/** Atomic block node persisting as standard Markdown `[name](asset://<id> "attachment")`. */
export const documentAttachmentNode = $node("document_attachment", () => ({
    group: "block",
    atom: true,
    selectable: true,
    draggable: true,
    attrs: {
        assetId: { default: "", validate: "string" },
        name: { default: "", validate: "string" },
    },
    parseDOM: [
        {
            tag: "div[data-notes-attachment-card]",
            getAttrs: (dom) => {
                if (
                    !dom ||
                    typeof dom === "string" ||
                    !("getAttribute" in dom) ||
                    typeof dom.getAttribute !== "function"
                ) {
                    return false;
                }
                const assetId = dom.getAttribute("data-asset-id") ?? "";
                const name = dom.getAttribute("data-asset-name") ?? "";
                if (!isSafeDocumentAssetId(assetId)) return false;
                return { assetId, name };
            },
        },
    ],
    toDOM: (node) => [
        "div",
        {
            class: "document-attachment-card",
            "data-notes-attachment-card": "true",
            "data-asset-id": String(node.attrs.assetId ?? ""),
            "data-asset-name": String(node.attrs.name ?? ""),
            contenteditable: "false",
        },
        String(node.attrs.name ?? "附件"),
    ],
    parseMarkdown: {
        match: ({ type }) => type === "documentAttachment",
        runner: (state, node, type) => {
            const data = (node.data ?? {}) as {
                assetId?: unknown;
                name?: unknown;
            };
            const assetId = typeof data.assetId === "string"
                ? data.assetId
                : "";
            const name = typeof data.name === "string" ? data.name : "未命名附件";
            if (!assetId) return;
            state.addNode(type, { assetId, name });
        },
    },
    toMarkdown: {
        match: (node) => node.type.name === "document_attachment",
        runner: (state, node) => {
            const assetId = String(node.attrs.assetId ?? "");
            const name = String(node.attrs.name ?? "未命名附件")
                .replaceAll("\r", " ")
                .replaceAll("\n", " ");
            state.openNode("paragraph");
            state.openNode("link", undefined, {
                url: `asset://${assetId}`,
                title: ATTACHMENT_LINK_TITLE,
            });
            state.addNode("text", undefined, name);
            state.closeNode();
            state.closeNode();
        },
    },
}));

type SvgShapeSpec = readonly [tag: string, attrs: Record<string, string>];

const CATEGORY_SVG_SHAPES: Record<DocumentAttachmentCategory, SvgShapeSpec[]> =
    {
        pdf: [
            ["path", { d: "M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" }],
            ["polyline", { points: "14 2 14 8 20 8" }],
            ["path", { d: "M9 15h6" }],
            ["path", { d: "M9 11h6" }],
        ],
        word: [
            ["path", { d: "M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" }],
            ["polyline", { points: "14 2 14 8 20 8" }],
            ["line", { x1: "16", x2: "8", y1: "13", y2: "13" }],
            ["line", { x1: "16", x2: "8", y1: "17", y2: "17" }],
        ],
        excel: [
            ["path", { d: "M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" }],
            ["polyline", { points: "14 2 14 8 20 8" }],
            ["path", { d: "M8 13h8" }],
            ["path", { d: "M8 17h8" }],
            ["path", { d: "M12 11v8" }],
        ],
        ppt: [
            ["path", { d: "M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" }],
            ["polyline", { points: "14 2 14 8 20 8" }],
            ["rect", { x: "8", y: "12", width: "8", height: "5", rx: "1" }],
        ],
        archive: [
            ["rect", { width: "20", height: "5", x: "2", y: "3", rx: "1" }],
            ["path", { d: "M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" }],
            ["path", { d: "M10 12h4" }],
        ],
        text: [
            ["path", { d: "M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" }],
            ["polyline", { points: "14 2 14 8 20 8" }],
            ["path", { d: "m10 13-2 2 2 2" }],
            ["path", { d: "m14 17 2-2-2-2" }],
        ],
        generic: [
            ["path", { d: "M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" }],
            ["polyline", { points: "14 2 14 8 20 8" }],
        ],
    };

const DOWNLOAD_SVG_SHAPES: SvgShapeSpec[] = [
    ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
    ["polyline", { points: "7 10 12 15 17 10" }],
    ["line", { x1: "12", x2: "12", y1: "15", y2: "3" }],
];

function createSvgIcon(
    doc: Document,
    shapes: SvgShapeSpec[],
    className: string,
): SVGSVGElement {
    const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.75");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", className);
    for (const [tag, attrs] of shapes) {
        const el = doc.createElementNS("http://www.w3.org/2000/svg", tag);
        for (const [key, value] of Object.entries(attrs)) {
            el.setAttribute(key, value);
        }
        svg.appendChild(el);
    }
    return svg;
}

export interface AttachmentNodeViewOptions {
    getDocumentId: () => string;
    getAssetMeta?: (assetId: string) => DocumentAssetDto | undefined;
}

/** Custom ProseMirror NodeView rendering `document_attachment` as a calm L1 card. */
export class DocumentAttachmentView implements NodeView {
    readonly dom: HTMLElement;
    private readonly iconWrap: HTMLSpanElement;
    private readonly nameEl: HTMLSpanElement;
    private readonly metaEl: HTMLSpanElement;
    private readonly downloadLink: HTMLAnchorElement;
    private node: ProseNode;
    private readonly view: EditorView;
    private readonly getPos: () => number | undefined;
    private readonly options: AttachmentNodeViewOptions;
    private readonly unsubscribeCache: () => void;

    constructor(
        node: ProseNode,
        view: EditorView,
        getPos: () => number | undefined,
        options: AttachmentNodeViewOptions,
    ) {
        this.node = node;
        this.view = view;
        this.getPos = getPos;
        this.options = options;

        const doc = view.dom.ownerDocument;
        this.dom = doc.createElement("div");
        this.dom.className = "document-attachment-card";
        this.dom.setAttribute("contenteditable", "false");
        this.dom.setAttribute("data-notes-attachment-card", "true");
        this.dom.setAttribute("role", "group");
        this.dom.tabIndex = 0;

        this.iconWrap = doc.createElement("span");
        this.iconWrap.className = "document-attachment-card__icon";
        this.iconWrap.setAttribute("aria-hidden", "true");

        const body = doc.createElement("span");
        body.className = "document-attachment-card__body";

        this.nameEl = doc.createElement("span");
        this.nameEl.className = "document-attachment-card__name";

        this.metaEl = doc.createElement("span");
        this.metaEl.className = "document-attachment-card__meta";

        body.append(this.nameEl, this.metaEl);

        this.downloadLink = doc.createElement("a");
        this.downloadLink.className =
            "document-attachment-card__download button button--ghost button--icon";
        this.downloadLink.setAttribute("data-editor-chrome", "true");
        this.downloadLink.rel = "noopener";
        this.downloadLink.appendChild(
            createSvgIcon(doc, DOWNLOAD_SVG_SHAPES, "icon-sm"),
        );
        this.downloadLink.addEventListener("click", (e) => {
            e.stopPropagation();
        });

        this.dom.append(this.iconWrap, body, this.downloadLink);
        this.dom.addEventListener("click", this.handleSelect);
        this.dom.addEventListener("dblclick", this.handleDoubleClick);
        this.dom.addEventListener("keydown", this.handleKeyDown);
        this.unsubscribeCache = subscribeDocumentAssetCache((docId) => {
            if (docId === this.options.getDocumentId()) {
                this.refreshMeta();
            }
        });
        this.updateContent(node);
    }

    private isInsideDownloadLink(target: EventTarget | null): boolean {
        if (!target) return false;
        if (target === this.downloadLink) return true;
        const NodeCtor = this.view.dom.ownerDocument.defaultView?.Node;
        return Boolean(
            NodeCtor &&
                target instanceof NodeCtor &&
                this.downloadLink.contains(target),
        );
    }

    private handleSelect = (event: MouseEvent): void => {
        if (event.button !== 0) return;
        if (this.isInsideDownloadLink(event.target)) return;
        const pos = this.getPos();
        if (typeof pos !== "number" || this.view.isDestroyed) return;
        try {
            this.view.dispatch(
                this.view.state.tr
                    .setSelection(
                        NodeSelection.create(this.view.state.doc, pos),
                    )
                    .setMeta(overlaySyncTriggerKey, true)
                    .setMeta("addToHistory", false),
            );
            this.view.focus();
        } catch {
            // Ignore stale position.
        }
    };

    private handleDoubleClick = (event: MouseEvent): void => {
        if (this.isInsideDownloadLink(event.target)) return;
        const assetId = String(this.node.attrs.assetId ?? "");
        const docId = this.options.getDocumentId();
        if (!assetId || !docId) return;
        triggerDocumentAssetDownload(
            docId,
            assetId,
            String(this.node.attrs.name ?? ""),
        );
    };

    private handleKeyDown = (event: KeyboardEvent): void => {
        if (this.isInsideDownloadLink(event.target)) return;
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            const pos = this.getPos();
            if (typeof pos !== "number" || this.view.isDestroyed) return;
            try {
                this.view.dispatch(
                    this.view.state.tr
                        .setSelection(
                            NodeSelection.create(this.view.state.doc, pos),
                        )
                        .setMeta(overlaySyncTriggerKey, true)
                        .setMeta("addToHistory", false),
                );
                this.view.focus();
            } catch {
                // Ignore stale position.
            }
            return;
        }
        if (event.key === "Delete" || event.key === "Backspace") {
            const pos = this.getPos();
            if (typeof pos !== "number" || this.view.isDestroyed) return;
            event.preventDefault();
            event.stopPropagation();
            const node = this.view.state.doc.nodeAt(pos);
            if (!node || node.type.name !== "document_attachment") return;
            this.view.dispatch(
                this.view.state.tr.delete(pos, pos + node.nodeSize),
            );
            this.view.focus();
        }
    };

    private updateContent(node: ProseNode): void {
        const assetId = String(node.attrs.assetId ?? "");
        const name = String(node.attrs.name ?? "未命名附件");
        const docId = this.options.getDocumentId();
        const meta = this.options.getAssetMeta?.(assetId);
        const category = classifyAttachmentCategory(
            meta?.mimeType ?? "",
            meta?.originalName ?? name,
        );
        const label = attachmentCategoryLabel(
            category,
            meta?.originalName ?? name,
        );

        this.dom.setAttribute("data-asset-id", assetId);
        this.dom.setAttribute("data-asset-name", name);
        this.dom.setAttribute("data-category", category);
        this.dom.setAttribute("aria-label", `附件：${name}`);

        this.iconWrap.replaceChildren(
            createSvgIcon(
                this.view.dom.ownerDocument,
                CATEGORY_SVG_SHAPES[category],
                "icon-md",
            ),
        );

        this.nameEl.textContent = name;
        this.nameEl.title = name;
        this.metaEl.textContent = meta
            ? `${label} · ${formatAssetBytes(meta.byteSize)}`
            : label;

        this.downloadLink.href = docId && assetId
            ? buildDocumentAssetUrl(docId, assetId)
            : "#";
        this.downloadLink.download = meta?.originalName ?? name;
        this.downloadLink.setAttribute("aria-label", `下载 ${name}`);
        this.downloadLink.title = `下载 ${name}`;
    }

    refreshMeta(): void {
        this.updateContent(this.node);
    }

    update(node: ProseNode): boolean {
        if (node.type.name !== "document_attachment") return false;
        this.node = node;
        this.updateContent(node);
        return true;
    }

    stopEvent(event: Event): boolean {
        return this.isInsideDownloadLink(event.target);
    }

    ignoreMutation(): boolean {
        return true;
    }

    selectNode(): void {
        this.dom.classList.add("ProseMirror-selectednode");
    }

    deselectNode(): void {
        this.dom.classList.remove("ProseMirror-selectednode");
    }

    destroy(): void {
        this.unsubscribeCache();
        this.dom.removeEventListener("click", this.handleSelect);
        this.dom.removeEventListener("dblclick", this.handleDoubleClick);
        this.dom.removeEventListener("keydown", this.handleKeyDown);
    }
}

export interface TrackedAttachmentUpload {
    id: string;
    name: string;
    documentId: string;
    bookmark: SelectionBookmark;
}

export const attachmentUploadTrackerKey = new PluginKey<
    TrackedAttachmentUpload[]
>("documentAttachmentUploadTracker");

export function createDocumentAttachmentPlugin(
    options: AttachmentNodeViewOptions,
): MilkdownPlugin {
    return $prose(() =>
        new Plugin<TrackedAttachmentUpload[]>({
            key: attachmentUploadTrackerKey,
            state: {
                init: () => [],
                apply(tr, value) {
                    const meta = tr.getMeta(attachmentUploadTrackerKey) as
                        | { type: "add"; item: TrackedAttachmentUpload }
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
                decorations(state) {
                    const list = attachmentUploadTrackerKey.getState(state) ??
                        [];
                    if (list.length === 0) return null;
                    const widgets = list.map((item) => {
                        const pos = Math.max(
                            0,
                            Math.min(
                                state.doc.content.size,
                                item.bookmark.resolve(state.doc).from,
                            ),
                        );
                        return Decoration.widget(
                            pos,
                            (view) => {
                                const el = view.dom.ownerDocument.createElement(
                                    "div",
                                );
                                el.className =
                                    "document-attachment-card document-attachment-card--uploading";
                                el.setAttribute("role", "status");
                                el.setAttribute("data-editor-chrome", "true");
                                el.textContent = `正在上传 ${item.name}…`;
                                return el;
                            },
                            { key: item.id, side: 1 },
                        );
                    });
                    return DecorationSet.create(state.doc, widgets);
                },
                nodeViews: {
                    document_attachment: (node, view, getPos) =>
                        new DocumentAttachmentView(
                            node,
                            view,
                            getPos,
                            options,
                        ),
                },
            },
        })
    );
}

const isEditorDead = (view: EditorView): boolean =>
    !view.dom ||
    ("isDestroyed" in view && Boolean(view.isDestroyed)) ||
    (typeof view.dom.isConnected === "boolean" && !view.dom.isConnected);

export function insertAttachmentNodeAt(
    view: EditorView,
    pos: number,
    assetId: string,
    name: string,
    removeUploadId?: string,
): boolean {
    if (isEditorDead(view)) return false;
    const nodeType = view.state.schema.nodes.document_attachment;
    if (!nodeType) return false;
    const safePos = Math.max(0, Math.min(view.state.doc.content.size, pos));
    const $pos = view.state.doc.resolve(safePos);
    const canReplaceEmptyTopLevel =
        $pos.depth === 1 &&
        $pos.parent.isTextblock &&
        $pos.parent.content.size === 0;
    const insertPos = $pos.depth >= 1
        ? (canReplaceEmptyTopLevel ? $pos.before(1) : $pos.after(1))
        : safePos;
    const replaceEnd = canReplaceEmptyTopLevel ? $pos.after(1) : insertPos;

    const card = nodeType.create({ assetId, name });
    const tr = view.state.tr;
    if (removeUploadId) {
        tr.setMeta(attachmentUploadTrackerKey, {
            type: "remove",
            id: removeUploadId,
        });
    }
    tr.replaceWith(insertPos, replaceEnd, card).scrollIntoView();
    view.dispatch(tr);
    return true;
}

export function renameDocumentAttachmentNode(
    view: EditorView,
    pos: number,
    nextName: string,
): boolean {
    if (isEditorDead(view)) return false;
    const node = view.state.doc.nodeAt(pos);
    if (!node || node.type.name !== "document_attachment") return false;
    const trimmed = nextName.trim();
    if (!trimmed) return false;
    const tr = view.state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        name: trimmed,
    });
    closeHistory(tr);
    view.dispatch(tr);
    return true;
}

export function insertExistingDocumentAttachment(
    handle: MarkdownEditorHandle,
    asset: Pick<DocumentAssetDto, "assetId" | "originalName">,
): boolean {
    if (!handle?.view || isEditorDead(handle.view)) return false;
    return insertAttachmentNodeAt(
        handle.view,
        handle.view.state.selection.to,
        asset.assetId,
        asset.originalName,
    );
}

export function findDocumentAttachmentPosByAssetId(
    doc: ProseNode,
    assetId: string,
): number | null {
    if (!assetId) return null;
    let found: number | null = null;
    doc.descendants((node, pos) => {
        if (found !== null) return false;
        if (
            node.type.name === "document_attachment" &&
            String(node.attrs.assetId ?? "") === assetId
        ) {
            found = pos;
            return false;
        }
        return true;
    });
    return found;
}

export async function uploadAndInsertDocumentAttachment(
    view: EditorView,
    file: File,
    pos: number,
    options: {
        getDocumentId?: () => string;
        documentId?: string;
        getAttachmentBinding?: () => object | null;
        onUploadAttachment: (file: File) => Promise<DocumentAssetDto>;
        onError: (message: string) => void;
    },
): Promise<boolean> {
    if (isEditorDead(view)) return false;
    const readDocId = () => options.getDocumentId?.() ?? options.documentId ?? "";
    const expectedDocId = readDocId();
    const binding = options.getAttachmentBinding?.();
    const ownsView = () => !isEditorDead(view) && readDocId() === expectedDocId &&
        options.getAttachmentBinding?.() === binding;
    const safePos = Math.max(0, Math.min(view.state.doc.content.size, pos));
    const bookmark = Selection.near(view.state.doc.resolve(safePos))
        .getBookmark();
    const uploadId = `att_${Date.now()}_${
        Math.random().toString(36).slice(2, 9)
    }`;

    view.dispatch(
        view.state.tr.setMeta(attachmentUploadTrackerKey, {
            type: "add",
            item: {
                id: uploadId,
                name: file.name || "附件",
                documentId: expectedDocId,
                bookmark,
            },
        }),
    );

    let asset: DocumentAssetDto;
    try {
        asset = await options.onUploadAttachment(file);
    } catch (error) {
        if (ownsView()) {
            view.dispatch(
                view.state.tr.setMeta(attachmentUploadTrackerKey, {
                    type: "remove",
                    id: uploadId,
                }),
            );
        } else if (options.getAttachmentBinding || options.getDocumentId) {
            // A pooled paste handler forwards to the current binding. The
            // panel instead owns its feedback across editor mode changes.
            return false;
        }
        options.onError(
            error instanceof Error ? error.message : "附件上传失败",
        );
        return false;
    }

    if (!ownsView()) return false;
    const tracked = (attachmentUploadTrackerKey.getState(view.state) ?? [])
        .find((u) => u.id === uploadId);
    if (
        !tracked ||
        tracked.documentId !== expectedDocId ||
        (expectedDocId && asset.documentId !== expectedDocId)
    ) {
        if (tracked) {
            view.dispatch(
                view.state.tr.setMeta(attachmentUploadTrackerKey, {
                    type: "remove",
                    id: uploadId,
                }),
            );
        }
        return false;
    }

    const targetPos = tracked.bookmark.resolve(view.state.doc).from;
    return insertAttachmentNodeAt(
        view,
        targetPos,
        asset.assetId,
        asset.originalName,
        uploadId,
    );
}
