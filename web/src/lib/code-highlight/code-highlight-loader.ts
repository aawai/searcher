import hljs from "highlight.js/lib/core";
import typescript from "highlight.js/lib/languages/typescript";
import javascript from "highlight.js/lib/languages/javascript";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import json from "highlight.js/lib/languages/json";
import bash from "highlight.js/lib/languages/bash";
import python from "highlight.js/lib/languages/python";
import sql from "highlight.js/lib/languages/sql";
import yaml from "highlight.js/lib/languages/yaml";
import markdown from "highlight.js/lib/languages/markdown";
import rust from "highlight.js/lib/languages/rust";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import http from "highlight.js/lib/languages/http";
import ini from "highlight.js/lib/languages/ini";
import nginx from "highlight.js/lib/languages/nginx";
import plaintext from "highlight.js/lib/languages/plaintext";

import { normalizeCodeLanguage } from "./code-languages.ts";

hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("css", css);
hljs.registerLanguage("json", json);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("python", python);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("go", go);
hljs.registerLanguage("java", java);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("http", http);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("nginx", nginx);
hljs.registerLanguage("plaintext", plaintext);

export interface HighlightSpan {
    from: number;
    to: number;
    className: string;
}

const TOKEN_RE = /<span class="([^"]+)">|<\/span>|([^<]+)|</g;

function unescapeHljsText(text: string): string {
    return text
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#x27;", "'")
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&");
}

/**
 * Pure parser converting highlight.js HTML output into exact plain-text character spans.
 * Uses zero DOM/innerHTML APIs so it works safely in browsers and happy-dom tests.
 */
export function parseHljsHtmlToSpans(html: string): HighlightSpan[] {
    const spans: HighlightSpan[] = [];
    const stack: string[] = [];
    let offset = 0;

    TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TOKEN_RE.exec(html)) !== null) {
        const full = match[0];
        if (match[1] !== undefined) {
            stack.push(match[1]);
            continue;
        }
        if (full === "</span>") {
            stack.pop();
            continue;
        }
        const chunk = match[2] !== undefined ? unescapeHljsText(match[2]) : "<";
        const nextOffset = offset + chunk.length;
        if (stack.length > 0 && nextOffset > offset) {
            spans.push({
                from: offset,
                to: nextOffset,
                className: stack.join(" "),
            });
        }
        offset = nextOffset;
    }

    return spans;
}

/** Highlights `code` using a registered language and returns character-range spans. */
export function highlightCodeToSpans(
    code: string,
    language: string,
): HighlightSpan[] {
    if (!code) return [];
    const normalized = normalizeCodeLanguage(language);
    if (!normalized || normalized === "plaintext") return [];
    try {
        const result = hljs.highlight(code, {
            language: normalized,
            ignoreIllegals: true,
        });
        return parseHljsHtmlToSpans(result.value);
    } catch {
        return [];
    }
}
