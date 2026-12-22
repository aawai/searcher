import {
    type ReactNode,
    useDeferredValue,
    useEffect,
    useMemo,
    useState,
} from "react";
import type { HighlightSpan } from "../../lib/code-highlight/code-highlight-loader.ts";
import { normalizeCodeLanguage } from "../../lib/code-highlight/code-languages.ts";

type HighlightFn = (code: string, language: string) => HighlightSpan[];

/** Creates a retryable, module-cached loader so transient chunk failures recover. */
export function createHighlightLoader(
    importer: () => Promise<HighlightFn>,
): () => Promise<HighlightFn | null> {
    let cached: HighlightFn | null = null;
    let loading: Promise<HighlightFn | null> | null = null;
    return () => {
        if (cached) return Promise.resolve(cached);
        if (!loading) {
            loading = importer()
                .then((fn) => {
                    cached = fn;
                    return fn;
                })
                .catch(() => {
                    loading = null;
                    return null;
                });
        }
        return loading;
    };
}

let cachedHighlighter: HighlightFn | null = null;
const loadHighlighter = createHighlightLoader(async () => {
    const mod = await import(
        "../../lib/code-highlight/code-highlight-loader.ts"
    );
    cachedHighlighter = mod.highlightCodeToSpans;
    return cachedHighlighter;
});

/**
 * Slices plain code text into safe React text and `.hljs-*` `<span>` nodes.
 * Uses zero DOM/innerHTML APIs and skips overlapping or out-of-bounds spans.
 */
export function renderHighlightedSpans(
    code: string,
    spans: readonly HighlightSpan[],
): ReactNode {
    if (spans.length === 0) return code;
    const nodes: ReactNode[] = [];
    let cursor = 0;
    for (let i = 0; i < spans.length; i++) {
        const span = spans[i];
        const from = Math.max(cursor, span.from);
        const to = Math.min(code.length, span.to);
        if (to <= from) continue;
        if (from > cursor) nodes.push(code.slice(cursor, from));
        nodes.push(
            <span key={i} className={span.className}>
                {code.slice(from, to)}
            </span>,
        );
        cursor = to;
    }
    if (cursor < code.length) nodes.push(code.slice(cursor));
    return nodes;
}

/**
 * Lazily highlights recognized code blocks using the shared highlight.js loader.
 * Defers updates during streaming to avoid jank and falls back to plain monospace
 * text before the loader resolves or for unknown/plaintext languages.
 */
export function HighlightedCode({
    className,
    lang,
    code,
}: {
    className?: string;
    lang: string;
    code: string;
}) {
    const normalizedLang = normalizeCodeLanguage(lang);
    const shouldHighlight = Boolean(
        normalizedLang && normalizedLang !== "plaintext" && code.length > 0,
    );
    const deferredCode = useDeferredValue(code);
    const [highlighter, setHighlighter] = useState<HighlightFn | null>(
        () => cachedHighlighter,
    );

    useEffect(() => {
        if (!shouldHighlight || highlighter) return;
        let cancelled = false;
        void loadHighlighter().then((fn) => {
            if (!cancelled && fn) setHighlighter(() => fn);
        });
        return () => {
            cancelled = true;
        };
    }, [shouldHighlight, highlighter]);

    const highlighted = useMemo(() => {
        if (!shouldHighlight || !highlighter) return null;
        const spans = highlighter(deferredCode, normalizedLang);
        return renderHighlightedSpans(deferredCode, spans);
    }, [shouldHighlight, highlighter, deferredCode, normalizedLang]);

    return <code className={className}>{highlighted ?? code}</code>;
}
