import {
    defaultValueCtx,
    Editor,
    EditorStatus,
    editorViewCtx,
    parserCtx,
    remarkStringifyOptionsCtx,
    rootCtx,
    serializerCtx,
} from "@milkdown/core";
import {
    codeBlockAttr,
    commonmark,
    inlineCodeAttr,
} from "@milkdown/preset-commonmark";
import {
    autoInsertSpanPlugin,
    extendListItemSchemaForTask,
    footnoteDefinitionSchema,
    footnoteReferenceSchema,
    remarkGFMPlugin,
    strikethroughAttr,
    strikethroughInputRule,
    strikethroughKeymap,
    strikethroughSchema,
    toggleStrikethroughCommand,
    wrapInTaskListInputRule,
} from "@milkdown/preset-gfm";
import { history } from "@milkdown/plugin-history";
import { $prose, getMarkdown } from "@milkdown/utils";
import { redo, undo } from "@milkdown/prose/history";
import { Slice } from "@milkdown/prose/model";
import { Plugin, PluginKey, type Transaction } from "@milkdown/prose/state";

import { codeBlockExitPlugin } from "./extensions/code-block-exit.ts";
import {
    remarkImageSanitizer,
    resizableImageSchema,
} from "./extensions/remark-image.ts";
import { richTablePlugins } from "./extensions/rich-table.ts";
import {
    remarkTextStylePlugin,
    textStyleRemarkHandler,
    textStyleSchema,
} from "./extensions/text-style.ts";

const nonTableGfm = [
    extendListItemSchemaForTask,
    footnoteDefinitionSchema,
    footnoteReferenceSchema,
    strikethroughAttr,
    strikethroughSchema,
    wrapInTaskListInputRule,
    strikethroughInputRule,
    strikethroughKeymap,
    toggleStrikethroughCommand,
    autoInsertSpanPlugin,
    remarkGFMPlugin,
].flat();
import type {
    MarkdownEditorChangeOrigin,
    MarkdownEditorEvent,
    MarkdownEditorHandle,
    MarkdownEditorOptions,
} from "./types.ts";
import {
    executeCommand,
    executeTableCommand,
    syncNativeTextSelection,
} from "./commands.ts";

export const originMetaKey = new PluginKey<MarkdownEditorChangeOrigin>(
    "markdownEditorChangeOrigin",
);

const KNOWN_ORIGINS = new Set<string>([
    "user",
    "initialization",
    "programmatic",
    "normalization",
]);

const isKnownOrigin = (value: unknown): value is MarkdownEditorChangeOrigin =>
    typeof value === "string" && KNOWN_ORIGINS.has(value);

function resolveTransactionOrigin(
    tr: Transaction,
    isReplacing: () => boolean,
    isInitialized: () => boolean,
): MarkdownEditorChangeOrigin {
    if (!isInitialized()) return "initialization";
    if (isReplacing()) return "programmatic";

    // Walk appendedTransaction chain so GFM fixTables / trailingNode inherit parent origin.
    let current: unknown = tr;
    while (current && typeof current === "object" && "getMeta" in current) {
        const curTr = current as Transaction;
        const meta = curTr.getMeta(originMetaKey);
        if (isKnownOrigin(meta)) return meta;
        current = curTr.getMeta("appendedTransaction");
    }
    return "user";
}

function createChangeOriginPlugin(
    onChange: ((event: MarkdownEditorEvent) => void) | undefined,
    isReplacing: () => boolean,
) {
    let initialized = false;
    const plugin = $prose((ctx) =>
        new Plugin({
            key: new PluginKey("markdownEditorChangeOriginListener"),
            state: {
                init: () => null,
                apply(tr, _value, _oldState, newState) {
                    if (!tr.docChanged) return null;
                    const origin = resolveTransactionOrigin(
                        tr,
                        isReplacing,
                        () => initialized,
                    );
                    if (origin !== "initialization" && onChange) {
                        const markdown = ctx.get(serializerCtx)(newState.doc);
                        onChange({ markdown, origin });
                    }
                    return null;
                },
            },
        })
    );
    return {
        plugin,
        enable: () => {
            initialized = true;
        },
    };
}

const softBreakPresentation = $prose(() =>
    new Plugin({
        props: {
            nodeViews: {
                // CommonMark displays soft breaks as spaces; Notes renders both kinds as breaks.
                hardbreak: () => ({ dom: document.createElement("br") }),
            },
        },
    })
);

function createDomEventsPlugin(options?: MarkdownEditorOptions) {
    const onComp = (type: "start" | "update" | "end") =>
    (
        _view: unknown,
        event: Event,
    ) => {
        options?.onComposition?.({
            type,
            data: (event as CompositionEvent).data,
        });
        return false;
    };
    return $prose(() =>
        new Plugin({
            key: new PluginKey("markdownEditorDomEvents"),
            props: {
                handleDOMEvents: {
                    focus: () => {
                        options?.onFocus?.();
                        return false;
                    },
                    blur: () => {
                        options?.onBlur?.();
                        return false;
                    },
                    keydown: (view, event) => {
                        const key = event as KeyboardEvent;
                        if (
                            !key.isComposing && key.keyCode !== 229 &&
                            (key.ctrlKey || key.metaKey) && !key.altKey &&
                            (key.key === "b" || key.key === "B" ||
                                key.key === "i" || key.key === "I")
                        ) {
                            syncNativeTextSelection(view);
                        }
                        return false;
                    },
                    compositionstart: onComp("start"),
                    compositionupdate: onComp("update"),
                    compositionend: onComp("end"),
                },
            },
        })
    );
}

/** Creates an isolated Milkdown editor instance mounted on `root`. */
export async function createMarkdownEditor(
    root: HTMLElement,
    markdown: string,
    onChange?: (event: MarkdownEditorEvent) => void,
    options?: MarkdownEditorOptions,
): Promise<MarkdownEditorHandle> {
    let isReplacing = false;
    let editor: Editor | null = null;
    const hadHostClass = root.classList.contains("markdown-editor");
    if (!hadHostClass) root.classList.add("markdown-editor");

    const originController = createChangeOriginPlugin(
        onChange,
        () => isReplacing,
    );

    try {
        const builder = Editor.make()
            .config((ctx) => {
                ctx.set(rootCtx, root);
                ctx.set(defaultValueCtx, markdown);
                ctx.update(remarkStringifyOptionsCtx, (prev) => ({
                    ...prev,
                    bullet: "-" as const,
                    rule: "-" as const,
                    handlers: {
                        ...(prev?.handlers ?? {}),
                        // deno-lint-ignore no-explicit-any
                        textStyle: textStyleRemarkHandler as any,
                    },
                }));
                ctx.set(codeBlockAttr.key, () => ({
                    pre: { spellcheck: "false" },
                    code: {
                        spellcheck: "false",
                        autocorrect: "off",
                        autocapitalize: "off",
                    },
                }));
                ctx.set(inlineCodeAttr.key, () => ({ spellcheck: "false" }));
            })
            .use(commonmark)
            .use(resizableImageSchema)
            .use(nonTableGfm)
            .use(richTablePlugins)
            .use(history)
            .use(remarkImageSanitizer)
            .use(remarkTextStylePlugin)
            .use(textStyleSchema)
            .use(codeBlockExitPlugin)
            .use(originController.plugin)
            .use(createDomEventsPlugin(options));

        if (options?.preserveSoftBreaks) builder.use(softBreakPresentation);
        if (options?.plugins?.length) builder.use(options.plugins);

        editor = builder;
        await editor.create();
    } catch (err) {
        if (!hadHostClass) root.classList.remove("markdown-editor");
        if (editor && editor.status === EditorStatus.Created) {
            try {
                await editor.destroy();
            } catch { /* ignore secondary cleanup error */ }
        }
        throw err;
    }

    await Promise.resolve();
    originController.enable();

    const view = editor.action((ctx) => ctx.get(editorViewCtx));
    let destroyed = false;

    return {
        getMarkdown: () => editor!.action(getMarkdown()),
        parseMarkdown: (source: string) =>
            editor!.action((ctx) => ctx.get(parserCtx)(source)) ?? null,
        replaceMarkdown: (newMarkdown: string) => {
            isReplacing = true;
            try {
                const newDoc = editor!.action((ctx) =>
                    ctx.get(parserCtx)(newMarkdown)
                );
                if (!newDoc) return;
                const tr = view.state.tr
                    .replace(
                        0,
                        view.state.doc.content.size,
                        new Slice(newDoc.content, 0, 0),
                    )
                    .setMeta(originMetaKey, "programmatic");
                view.dispatch(tr);
            } finally {
                isReplacing = false;
            }
        },
        focus: () => view.focus(),
        undo: () => undo(view.state, view.dispatch),
        redo: () => redo(view.state, view.dispatch),
        destroy: async () => {
            if (destroyed) return;
            destroyed = true;
            if (!hadHostClass) root.classList.remove("markdown-editor");
            await editor!.destroy();
        },
        view,
        executeCommand: (command, params) =>
            editor!.action((ctx) => executeCommand(ctx, command, params)),
        executeTableCommand: (command) =>
            editor!.action((ctx) => executeTableCommand(ctx, command)),
    };
}
