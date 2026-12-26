import type { DocumentAssetDto } from "@shared/documents.ts";
import { EditorState } from "@milkdown/prose/state";
import type { Node as ProseNode } from "@milkdown/prose/model";
import type { EditorView } from "@milkdown/prose/view";
import type {
    MarkdownEditorCompositionEvent,
    MarkdownEditorEvent,
    MarkdownEditorHandle,
} from "../markdown-editor/types.ts";
import type {
    DocumentPagination,
    PaginationMode,
    PaginationSnapshot,
} from "./document-pagination.ts";
import type { UpdateDocumentSettingsInput } from "./paper.ts";

export interface PooledEngineBinding {
    getDocumentId(): string;
    onChange(event: MarkdownEditorEvent): void;
    onComposition(event: MarkdownEditorCompositionEvent): void;
    onUpload(file: File): Promise<string>;
    onUploadAttachment(file: File): Promise<DocumentAssetDto>;
    getAssetMeta(assetId: string): DocumentAssetDto | undefined;
    onError(message: string): void;
    onToolbarStateChange(view: EditorView): void;
    onKeyDown(view: EditorView, event: KeyboardEvent): boolean;
    onPaginationLayout(snapshot: PaginationSnapshot): void;
}

export interface PooledEngineBindingRef {
    current: PooledEngineBinding | null;
}

export interface AcquireEngineParams {
    userId: string;
    mountPoint: HTMLElement;
    viewport: HTMLElement;
    scrollViewport?: HTMLElement;
    markdown: string;
    mode: PaginationMode;
    paper: UpdateDocumentSettingsInput;
    binding: PooledEngineBinding;
}

export interface PooledEngineHandle {
    readonly editor: MarkdownEditorHandle;
    readonly pagination: DocumentPagination;
    readonly hostElement: HTMLElement;
    readonly reused: boolean;
    release(options?: { purge?: boolean }): void;
}

export interface RawPooledEngine {
    readonly userId: string;
    readonly hostElement: HTMLElement;
    readonly editor: MarkdownEditorHandle;
    readonly pagination: DocumentPagination;
    readonly bindingRef: PooledEngineBindingRef;
}

export type PooledEngineFactory = (
    params: AcquireEngineParams,
    hostElement: HTMLElement,
    bindingRef: PooledEngineBindingRef,
) => Promise<{
    editor: MarkdownEditorHandle;
    pagination: DocumentPagination;
}>;

export interface MilkdownEnginePoolOptions {
    readonly maxIdle?: number;
    readonly createEngine?: PooledEngineFactory;
}

const HOST_CLASS_NAME =
    "document-continuous-editor markdown-editor-pool-host flex flex-[1_0_auto] cursor-text flex-col";

async function defaultCreateEngine(
    params: AcquireEngineParams,
    hostElement: HTMLElement,
    bindingRef: PooledEngineBindingRef,
): Promise<{
    editor: MarkdownEditorHandle;
    pagination: DocumentPagination;
}> {
    // Keep Milkdown/ProseMirror and pagination lazily imported out of the initial chunk.
    const [
        { createMarkdownEditor },
        { createDocumentExtensions },
        { createDocumentPagination },
    ] = await Promise.all([
        import("../markdown-editor/runtime.ts"),
        import("./editor-extensions.ts"),
        import("./document-pagination.ts"),
    ]);

    const pagination = createDocumentPagination(hostElement, params.viewport, {
        paper: params.paper,
        initialMode: params.mode,
        scrollViewport: params.scrollViewport,
        onLayout: (snapshot) =>
            bindingRef.current?.onPaginationLayout(snapshot),
    });

    const plugins = createDocumentExtensions({
        get documentId() {
            return bindingRef.current?.getDocumentId() ?? "";
        },
        onUpload: (file) =>
            bindingRef.current
                ? bindingRef.current.onUpload(file)
                : Promise.reject(new Error("编辑器已卸载")),
        onUploadAttachment: (file) =>
            bindingRef.current
                ? bindingRef.current.onUploadAttachment(file)
                : Promise.reject(new Error("编辑器已卸载")),
        getAssetMeta: (assetId) => bindingRef.current?.getAssetMeta(assetId),
        onError: (message) => bindingRef.current?.onError(message),
        onToolbarStateChange: (view) =>
            bindingRef.current?.onToolbarStateChange(view),
        onKeyDown: (view, event) =>
            bindingRef.current?.onKeyDown(view, event) ?? false,
    });
    plugins.push(pagination.plugin);

    const editor = await createMarkdownEditor(
        hostElement,
        params.markdown,
        (event) => bindingRef.current?.onChange(event),
        {
            plugins,
            onComposition: (event) => bindingRef.current?.onComposition(event),
        },
    );
    pagination.attach(editor);
    return { editor, pagination };
}

function replaceEditorStateClean(
    editor: MarkdownEditorHandle,
    markdown: string,
): void {
    const { view } = editor;
    const { schema, plugins } = view.state;
    let doc = editor.parseMarkdown(markdown) ?? schema.topNodeType.createAndFill();
    if (!doc) return;
    // Match trailingPageBreakNormalizerPlugin invariant without emitting a user event or history step.
    const paragraphType = schema.nodes.paragraph;
    if (paragraphType && doc.lastChild?.type.name === "pagebreak") {
        const children: ProseNode[] = [];
        doc.forEach((child) => {
            children.push(child);
        });
        children.push(paragraphType.create());
        doc = schema.topNodeType.create(null, children);
    }
    const nextState = EditorState.create({
        schema,
        doc,
        plugins,
    });
    view.updateState(nextState);
}

/**
 * Resident reusable Milkdown/ProseMirror engine pool scoped by `userId`.
 * Moving the pooled host DOM container and calling `EditorState.create` resets
 * undo/redo history and transient plugin state while avoiding Milkdown rebuilds.
 */
export class MilkdownEnginePool {
    private readonly maxIdle: number;
    private readonly createEngine: PooledEngineFactory;
    private readonly idle: RawPooledEngine[] = [];
    private activeUserId: string | null = null;
    private disposed = false;

    constructor(options: MilkdownEnginePoolOptions = {}) {
        this.maxIdle = Math.max(0, options.maxIdle ?? 1);
        this.createEngine = options.createEngine ?? defaultCreateEngine;
    }

    private ensureUser(userId: string): void {
        if (this.activeUserId !== null && this.activeUserId !== userId) {
            this.destroyIdle();
        }
        this.activeUserId = userId;
        this.disposed = false;
    }

    private destroyEntry(entry: RawPooledEngine): void {
        entry.bindingRef.current = null;
        try {
            entry.pagination.destroy();
        } catch {
            // Pagination may already be torn down.
        }
        entry.hostElement.remove();
        void entry.editor.destroy().catch(() => {});
    }

    private destroyIdle(): void {
        while (this.idle.length > 0) {
            const entry = this.idle.pop();
            if (entry) this.destroyEntry(entry);
        }
    }

    private makeHandle(
        entry: RawPooledEngine,
        reused: boolean,
    ): PooledEngineHandle {
        const state = { released: false };
        return {
            editor: entry.editor,
            pagination: entry.pagination,
            hostElement: entry.hostElement,
            reused,
            release: (options?: { purge?: boolean }) => {
                if (state.released) return;
                state.released = true;
                entry.bindingRef.current = null;
                try {
                    entry.pagination.detachViewport();
                } catch {
                    // Viewport may already be detached.
                }
                entry.hostElement.remove();
                if (
                    options?.purge ||
                    this.disposed ||
                    this.activeUserId !== entry.userId ||
                    this.idle.length >= this.maxIdle
                ) {
                    this.destroyEntry(entry);
                    return;
                }
                this.idle.push(entry);
            },
        };
    }

    hasIdle(userId: string): boolean {
        return !this.disposed && this.activeUserId === userId &&
            this.idle.length > 0;
    }

    get idleCount(): number {
        return this.idle.length;
    }

    acquireSync(params: AcquireEngineParams): PooledEngineHandle | null {
        this.ensureUser(params.userId);
        const entry = this.idle.pop();
        if (!entry) return null;

        // Swap binding and build the new ProseMirror DOM detached before reparenting.
        entry.bindingRef.current = params.binding;
        replaceEditorStateClean(entry.editor, params.markdown);
        params.mountPoint.appendChild(entry.hostElement);
        entry.pagination.rebind({
            viewport: params.viewport,
            scrollViewport: params.scrollViewport,
            paper: params.paper,
            mode: params.mode,
            onLayout: (snapshot) =>
                entry.bindingRef.current?.onPaginationLayout(snapshot),
        });
        return this.makeHandle(entry, true);
    }

    async createAndAcquire(
        params: AcquireEngineParams,
        isCanceled: () => boolean = () => false,
    ): Promise<PooledEngineHandle | null> {
        const sync = this.acquireSync(params);
        if (sync) return sync;

        const hostElement = params.mountPoint.ownerDocument.createElement("div");
        hostElement.className = HOST_CLASS_NAME;
        params.mountPoint.appendChild(hostElement);

        const bindingRef: PooledEngineBindingRef = { current: params.binding };
        try {
            const { editor, pagination } = await this.createEngine(
                params,
                hostElement,
                bindingRef,
            );
            const entry: RawPooledEngine = {
                userId: params.userId,
                hostElement,
                editor,
                pagination,
                bindingRef,
            };
            const handle = this.makeHandle(entry, false);
            if (isCanceled() || this.disposed || this.activeUserId !== params.userId) {
                handle.release();
                return null;
            }
            return handle;
        } catch (err) {
            bindingRef.current = null;
            hostElement.remove();
            throw err;
        }
    }

    purgeIdle(): void {
        this.destroyIdle();
    }

    clearUser(userId: string): void {
        if (this.activeUserId === userId) {
            this.destroyIdle();
            this.activeUserId = null;
        }
    }

    destroyAll(): void {
        this.disposed = true;
        this.destroyIdle();
        this.activeUserId = null;
    }
}
