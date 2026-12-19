import { $prose } from "@milkdown/utils";
import type { Node as ProseNode } from "@milkdown/prose/model";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/prose/view";

import { originMetaKey } from "../runtime.ts";
import { normalizeCodeLanguage } from "../../../lib/code-highlight/code-languages.ts";
import type { HighlightSpan } from "../../../lib/code-highlight/code-highlight-loader.ts";

type HighlightFn = (code: string, language: string) => HighlightSpan[];

let cachedHighlighter: HighlightFn | null = null;
let loadingPromise: Promise<HighlightFn | null> | null = null;

function loadHighlighter(): Promise<HighlightFn | null> {
    if (cachedHighlighter) return Promise.resolve(cachedHighlighter);
    if (!loadingPromise) {
        loadingPromise = import(
            "../../../lib/code-highlight/code-highlight-loader.ts"
        )
            .then((mod) => {
                cachedHighlighter = mod.highlightCodeToSpans;
                return cachedHighlighter;
            })
            .catch(() => {
                loadingPromise = null;
                return null;
            });
    }
    return loadingPromise;
}

function docNeedsHighlighter(doc: ProseNode): boolean {
    let needed = false;
    doc.descendants((node) => {
        if (needed) return false;
        if (node.type.name === "code_block") {
            const lang = normalizeCodeLanguage(
                typeof node.attrs.language === "string"
                    ? node.attrs.language
                    : "",
            );
            if (lang && lang !== "plaintext" && node.textContent.length > 0) {
                needed = true;
                return false;
            }
        }
        return undefined;
    });
    return needed;
}

function buildDecorations(doc: ProseNode): DecorationSet {
    if (!cachedHighlighter) return DecorationSet.empty;
    const decorations: Decoration[] = [];
    doc.descendants((node, pos) => {
        if (node.type.name !== "code_block") return;
        const lang = typeof node.attrs.language === "string"
            ? node.attrs.language
            : "";
        if (!lang || !node.textContent) return false;
        const spans = cachedHighlighter!(node.textContent, lang);
        const base = pos + 1;
        const maxPos = pos + node.nodeSize - 1;
        for (const span of spans) {
            const from = base + span.from;
            const to = base + span.to;
            if (from >= base && to <= maxPos && to > from) {
                decorations.push(
                    Decoration.inline(from, to, { class: span.className }),
                );
            }
        }
        return false;
    });
    return decorations.length > 0
        ? DecorationSet.create(doc, decorations)
        : DecorationSet.empty;
}

export const codeHighlightKey = new PluginKey<DecorationSet>(
    "codeBlockHighlight",
);

/**
 * Lightweight syntax highlighting plugin for Milkdown `code_block` nodes.
 * Dynamically imports `highlight.js` only when a recognized language code block exists,
 * and refreshes inline decorations via a non-history normalization transaction.
 */
export const codeBlockHighlightPlugin = $prose(() =>
    new Plugin<DecorationSet>({
        key: codeHighlightKey,
        state: {
            init: (_config, state) => buildDecorations(state.doc),
            apply: (tr, oldDecorations, _oldState, newState) => {
                const meta = tr.getMeta(codeHighlightKey) as
                    | { ready?: boolean }
                    | undefined;
                if (tr.docChanged || meta?.ready) {
                    return buildDecorations(newState.doc);
                }
                return oldDecorations;
            },
        },
        props: {
            decorations: (state) => codeHighlightKey.getState(state),
        },
        view(initialView) {
            let pending = false;
            const ensureLoaded = (view: EditorView) => {
                if (cachedHighlighter || pending) return;
                if (!docNeedsHighlighter(view.state.doc)) return;
                pending = true;
                void loadHighlighter().then((fn) => {
                    pending = false;
                    if (!fn || view.isDestroyed) return;
                    if (
                        typeof view.dom?.isConnected === "boolean" &&
                        !view.dom.isConnected
                    ) return;
                    const tr = view.state.tr
                        .setMeta(codeHighlightKey, { ready: true })
                        .setMeta(originMetaKey, "normalization")
                        .setMeta("addToHistory", false);
                    view.dispatch(tr);
                });
            };
            ensureLoaded(initialView);
            return {
                update(view, prevState) {
                    if (view.state.doc !== prevState.doc) {
                        ensureLoaded(view);
                    }
                },
            };
        },
    })
);
