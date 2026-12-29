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
import { redo, redoDepth, undo, undoDepth } from "@milkdown/prose/history";
import { EditorState, Plugin, PluginKey } from "@milkdown/prose/state";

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
                            (key.ctrlKey || key.metaKey) && !key.altKey
                        ) {
                            const name = key.key.toLowerCase();
                            if (name === "b" || name === "i") {
                                syncNativeTextSelection(view);
                            }
                            // Do not fall through to a prior mount's native undo.
                            if (name === "z" || name === "y") {
                                const depth = name === "y" || key.shiftKey
                                    ? redoDepth
                                    : undoDepth;
                                if (!depth(view.state)) {
                                    key.preventDefault();
                                    return true;
                                }
                            }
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
    let editor: Editor | null = null;
    const hadHostClass = root.classList.contains("markdown-editor");
    if (!hadHostClass) root.classList.add("markdown-editor");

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

    const view = editor.action((ctx) => ctx.get(editorViewCtx));
    const serialize = editor.action((ctx) => ctx.get(serializerCtx));
    let baseline = view.state.doc;
    let source = markdown;
    let destroyed = false;

    // Classify the root transaction, not individual appended steps. Milkdown
    // also dispatches non-history heading IDs from inside view.updateState.
    view.setProps({
        dispatchTransaction(tr) {
            const previous = view.state;
            const next = previous.apply(tr);
            const explicit = tr.getMeta(originMetaKey);
            if (
                !tr.docChanged || next.doc.eq(previous.doc) ||
                explicit === "initialization" ||
                (!explicit && tr.getMeta("addToHistory") === false)
            ) {
                view.updateState(next);
                return;
            }
            const origin = isKnownOrigin(explicit) ? explicit : "user";
            let body = serialize(next.doc);
            // An undo can still carry the edited heading's derived ID until
            // view.updateState. Compare content only at the history boundary;
            // depth alone is insufficient when older steps were evicted.
            if (
                !undoDepth(next) && redoDepth(next) &&
                (next.doc.eq(baseline) || body === serialize(baseline))
            ) body = source;
            if (origin === "user" && options?.beforeChange?.(body) === false) {
                // Native input may already have mutated the editable DOM.
                view.updateState(previous);
                return;
            }
            view.updateState(next);
            onChange?.({ markdown: body, origin });
        },
    });

    return {
        getMarkdown: () => editor!.action(getMarkdown()),
        serializeMarkdown: serialize,
        parseMarkdown: (source: string) =>
            editor!.action((ctx) => ctx.get(parserCtx)(source)) ?? null,
        replaceMarkdown: (newMarkdown, notify = true) => {
            const doc = editor!.action((ctx) => ctx.get(parserCtx)(newMarkdown));
            if (!doc) return;
            const fresh = EditorState.create({ doc, plugins: view.state.plugins });
            // Run schema fixups (including a final page break's editable
            // paragraph) without exposing a replace step to either stack.
            view.updateState(fresh.apply(
                fresh.tr.setMeta(originMetaKey, "initialization")
                    .setMeta("addToHistory", false),
            ));
            baseline = view.state.doc;
            source = newMarkdown;
            if (notify) onChange?.({ markdown: source, origin: "programmatic" });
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
