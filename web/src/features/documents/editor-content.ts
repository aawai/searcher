export interface DocumentOutlineItem {
    /** Heading level from 1 (H1) to 6 (H6) */
    level: number;
    /** Plain text title of heading, or "未命名标题" if empty */
    text: string;
    /** 0-based sequential order of this heading within the document */
    index: number;
}

export interface DocumentAnalysis {
    /** Deterministic count of CJK characters + tokenized alphanumeric words, excluding Markdown syntax */
    wordCount: number;
    /** Derived estimated reading minutes (at ~300 words/min, 0 if empty, minimum 1 if non-empty) */
    readingMinutes: number;
    /** Outline items for all H1-H6 headings in document order */
    outline: DocumentOutlineItem[];
}

const CJK_SINGLE_CHAR_REGEX =
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u;
const MARKDOWN_SYNTAX_ONLY_REGEX = /^[*_~`#\-\s]*$/;
const ATX_HEADING_REGEX = /^(#{1,6})(?:[ \t]+(.*))?$/;
const SETEXT_UNDERLINE_REGEX = /^(=+|-+)[ \t]*$/;
const THEMATIC_BREAK_REGEX =
    /^(?:\*[ \t]*){3,}$|^(?:-[ \t]*){3,}$|^(?:_[ \t]*){3,}$/;
const FENCE_OPEN_REGEX = /^(`{3,}|~{3,})(.*)$/;
const TABLE_DELIMITER_REGEX =
    /^\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+\|?[ \t]*$|^\|[ \t]*:?-{1,}:?[ \t]*\|[ \t]*$/;
const LIST_MARKER_REGEX =
    /^(?:[-*+][ \t]+|\d{1,9}[.)][ \t]+)(?:\[[ xX]\][ \t]+)?/;
const LINK_DEF_REGEX = /^\[[^\]]+\]:[ \t]*\S/;
const AUTOLINK_REGEX =
    /^(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*|[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>/;
const HTML_TAG_REGEX =
    /^(?:!--[\s\S]*?-->|\/?[A-Za-z][A-Za-z0-9-]*(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>)/;

function isAsciiAlnum(code: number): boolean {
    return (
        (code >= 0x30 && code <= 0x39) || // 0-9
        (code >= 0x41 && code <= 0x5a) || // A-Z
        (code >= 0x61 && code <= 0x7a) // a-z
    );
}

function isAsciiPunctuation(code: number): boolean {
    return (
        (code >= 0x21 && code <= 0x2f) ||
        (code >= 0x3a && code <= 0x40) ||
        (code >= 0x5b && code <= 0x60) ||
        (code >= 0x7b && code <= 0x7e)
    );
}

function isCjkCodePoint(code: number, text: string, index: number): number {
    // Fast-path common BMP CJK ranges (100% subsets of Han/Hiragana/Katakana/Hangul)
    if (
        (code >= 0x4e00 && code <= 0x9fff) ||
        (code >= 0x3400 && code <= 0x4dbf) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0x3041 && code <= 0x3096) ||
        (code >= 0x30a1 && code <= 0x30fa)
    ) {
        return 1;
    }
    // Skip common non-CJK blocks (Latin, Greek, Cyrillic, general punctuation, etc.)
    if (code < 0x1100 || (code >= 0x2000 && code < 0x2e80)) {
        return 0;
    }
    // Surrogate pair (e.g. CJK Extension B-I)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
        const pair = text.slice(index, index + 2);
        return CJK_SINGLE_CHAR_REGEX.test(pair) ? 2 : -2;
    }
    return CJK_SINGLE_CHAR_REGEX.test(text[index]) ? 1 : 0;
}

/**
 * Deterministic single-pass word count algorithm:
 * - CJK characters: 1 character = 1 word
 * - English & alphanumeric words: whitespace/punctuation separated tokenized words
 */
export function countDocumentWords(text: string): number {
    const len = text.length;
    if (len === 0) return 0;

    let count = 0;
    let i = 0;
    while (i < len) {
        const code = text.charCodeAt(i);
        if (isAsciiAlnum(code)) {
            count++;
            i++;
            while (i < len && isAsciiAlnum(text.charCodeAt(i))) {
                i++;
            }
            if (
                i + 1 < len &&
                (text.charCodeAt(i) === 0x27 ||
                    text.charCodeAt(i) === 0x2019) &&
                isAsciiAlnum(text.charCodeAt(i + 1))
            ) {
                i += 2;
                while (i < len && isAsciiAlnum(text.charCodeAt(i))) {
                    i++;
                }
            }
            continue;
        }
        if (code >= 0x1100) {
            const cjkStep = isCjkCodePoint(code, text, i);
            if (cjkStep > 0) {
                count++;
                i += cjkStep;
                continue;
            }
            if (cjkStep < 0) {
                i += -cjkStep;
                continue;
            }
        }
        i++;
    }
    return count;
}

/**
 * Calculates estimated reading time in minutes:
 * - 0 words -> 0 minutes
 * - >0 words -> ceil(wordCount / 300) with a minimum of 1 minute
 */
export function calculateReadingMinutes(wordCount: number): number {
    return wordCount <= 0 ? 0 : Math.max(1, Math.ceil(wordCount / 300));
}

function findMatchingBracket(text: string, openIndex: number): number {
    let depth = 0;
    const len = text.length;
    for (let i = openIndex; i < len; i++) {
        const ch = text.charCodeAt(i);
        if (ch === 0x5c /* \ */) {
            i++;
            continue;
        }
        if (ch === 0x60 /* ` */) {
            let ticks = 1;
            while (i + ticks < len && text.charCodeAt(i + ticks) === 0x60) {
                ticks++;
            }
            const closeIdx = findClosingBackticks(text, i + ticks, ticks);
            if (closeIdx !== -1) {
                i = closeIdx + ticks - 1;
                continue;
            }
            i += ticks - 1;
            continue;
        }
        if (ch === 0x5b /* [ */) {
            depth++;
        } else if (ch === 0x5d /* ] */) {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function findClosingBackticks(
    text: string,
    start: number,
    count: number,
): number {
    const len = text.length;
    let i = start;
    while (i < len) {
        if (text.charCodeAt(i) === 0x60) {
            let run = 1;
            while (i + run < len && text.charCodeAt(i + run) === 0x60) {
                run++;
            }
            if (run === count) return i;
            i += run;
        } else {
            i++;
        }
    }
    return -1;
}

function skipLinkDestination(text: string, openParen: number): number {
    const len = text.length;
    let depth = 0;
    for (let i = openParen; i < len; i++) {
        const ch = text.charCodeAt(i);
        if (ch === 0x5c /* \ */) {
            i++;
            continue;
        }
        if (ch === 0x28 /* ( */) {
            depth++;
        } else if (ch === 0x29 /* ) */) {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function isIntrawordUnderscore(
    text: string,
    start: number,
    end: number,
): boolean {
    if (start <= 0 || end >= text.length) return false;
    return isAsciiAlnum(text.charCodeAt(start - 1)) &&
        isAsciiAlnum(text.charCodeAt(end));
}

/**
 * Strips inline Markdown syntax (code spans, images, links, autolinks, HTML,
 * emphasis/strong/strikethrough, backslash escapes) while preserving word
 * boundaries between adjacent text and formatted spans.
 */
function stripInlineMarkdown(text: string, keepHtml = false): string {
    const len = text.length;
    if (len === 0) return "";

    let out = "";
    let i = 0;

    while (i < len) {
        const code = text.charCodeAt(i);

        // Backslash escape
        if (
            code === 0x5c /* \ */ &&
            i + 1 < len &&
            isAsciiPunctuation(text.charCodeAt(i + 1))
        ) {
            out += text[i + 1];
            i += 2;
            continue;
        }

        // Code span
        if (code === 0x60 /* ` */) {
            let ticks = 1;
            while (i + ticks < len && text.charCodeAt(i + ticks) === 0x60) {
                ticks++;
            }
            const closeIdx = findClosingBackticks(text, i + ticks, ticks);
            if (closeIdx !== -1) {
                let inner = text.slice(i + ticks, closeIdx);
                if (
                    inner.length >= 2 &&
                    inner.startsWith(" ") &&
                    inner.endsWith(" ") &&
                    inner.trim().length > 0
                ) {
                    inner = inner.slice(1, -1);
                }
                out += inner;
                i = closeIdx + ticks;
                continue;
            }
            out += text.slice(i, i + ticks);
            i += ticks;
            continue;
        }

        // Image: ![alt](url) or ![alt][ref] -> excluded
        if (
            code === 0x21 /* ! */ && i + 1 < len &&
            text.charCodeAt(i + 1) === 0x5b /* [ */
        ) {
            const closeBracket = findMatchingBracket(text, i + 1);
            if (closeBracket !== -1) {
                const next = closeBracket + 1;
                if (next < len && text.charCodeAt(next) === 0x28 /* ( */) {
                    const closeParen = skipLinkDestination(text, next);
                    if (closeParen !== -1) {
                        i = closeParen + 1;
                        continue;
                    }
                } else if (
                    next < len && text.charCodeAt(next) === 0x5b /* [ */
                ) {
                    const closeRef = findMatchingBracket(text, next);
                    if (closeRef !== -1) {
                        i = closeRef + 1;
                        continue;
                    }
                }
            }
        }

        // Link: [label](url) or [label][ref]
        if (code === 0x5b /* [ */) {
            const closeBracket = findMatchingBracket(text, i);
            if (closeBracket !== -1) {
                const next = closeBracket + 1;
                if (next < len && text.charCodeAt(next) === 0x28 /* ( */) {
                    const closeParen = skipLinkDestination(text, next);
                    if (closeParen !== -1) {
                        out += stripInlineMarkdown(
                            text.slice(i + 1, closeBracket),
                            keepHtml,
                        );
                        i = closeParen + 1;
                        continue;
                    }
                } else if (
                    next < len && text.charCodeAt(next) === 0x5b /* [ */
                ) {
                    const closeRef = findMatchingBracket(text, next);
                    if (closeRef !== -1) {
                        out += stripInlineMarkdown(
                            text.slice(i + 1, closeBracket),
                            keepHtml,
                        );
                        i = closeRef + 1;
                        continue;
                    }
                }
            }
        }

        // Autolink or inline HTML tag/comment
        if (code === 0x3c /* < */) {
            const rest = text.slice(i + 1);
            const autoMatch = AUTOLINK_REGEX.exec(rest);
            if (autoMatch) {
                out += autoMatch[0].slice(0, -1);
                i += 1 + autoMatch[0].length;
                continue;
            }
            const htmlMatch = HTML_TAG_REGEX.exec(rest);
            if (htmlMatch) {
                if (keepHtml) {
                    out += "<" + htmlMatch[0];
                }
                i += 1 + htmlMatch[0].length;
                continue;
            }
        }

        // Emphasis / strong / strikethrough markers (*, _, ~)
        if (
            code === 0x2a /* * */ || code === 0x5f /* _ */ ||
            code === 0x7e /* ~ */
        ) {
            let run = 1;
            while (i + run < len && text.charCodeAt(i + run) === code) {
                run++;
            }
            if (code === 0x5f && isIntrawordUnderscore(text, i, i + run)) {
                out += text.slice(i, i + run);
            } else if (code === 0x7e && run > 2) {
                out += text.slice(i, i + run);
            }
            // Otherwise strip emphasis/strikethrough marker run
            i += run;
            continue;
        }

        out += text[i];
        i++;
    }

    return out;
}

function stripClosingAtxHashes(content: string): string {
    const trimmed = content.trimEnd();
    if (!trimmed.endsWith("#")) return trimmed;
    let end = trimmed.length;
    while (end > 0 && trimmed.charCodeAt(end - 1) === 0x23 /* # */) {
        end--;
    }
    if (end === 0) return "";
    const before = trimmed.charCodeAt(end - 1);
    if (before === 0x20 || before === 0x09) {
        return trimmed.slice(0, end).trimEnd();
    }
    return trimmed;
}

function countLeadingIndent(line: string): { spaces: number; index: number } {
    let spaces = 0;
    let index = 0;
    while (index < line.length) {
        const ch = line.charCodeAt(index);
        if (ch === 0x20) {
            spaces++;
            index++;
        } else if (ch === 0x09) {
            spaces += 4 - (spaces % 4);
            index++;
        } else {
            break;
        }
    }
    return { spaces, index };
}

/**
 * Comprehensive single-pass analysis of document markdown:
 * - Deterministic word count (syntax excluded, CJK chars + English words)
 * - Estimated reading minutes
 * - Outline items (H1-H6 with fallback "未命名标题" for empty headings)
 */
export function analyzeDocumentMarkdown(body: string): DocumentAnalysis {
    if (!body || typeof body !== "string" || !body.trim()) {
        return {
            wordCount: 0,
            readingMinutes: 0,
            outline: [],
        };
    }

    const lines = body.split(/\r\n|\r|\n/);
    const outline: DocumentOutlineItem[] = [];
    let headingIndex = 0;
    let wordCount = 0;

    let fenceChar = 0;
    let fenceLen = 0;
    let inHtmlComment = false;
    let prevWasBlank = true;
    let pendingPara: string[] = [];

    const flushParagraph = () => {
        if (pendingPara.length === 0) return;
        const raw = pendingPara.length === 1
            ? pendingPara[0]
            : pendingPara.join("\n");
        pendingPara = [];
        const stripped = stripInlineMarkdown(raw, false);
        wordCount += countDocumentWords(stripped);
    };

    const pushHeading = (level: number, rawContent: string) => {
        const headingText = stripInlineMarkdown(rawContent, true).trim();
        const isEmpty = headingText.length === 0 ||
            MARKDOWN_SYNTAX_ONLY_REGEX.test(headingText);
        outline.push({
            level,
            text: isEmpty ? "未命名标题" : headingText,
            index: headingIndex++,
        });
        const bodyText = stripInlineMarkdown(rawContent, false);
        wordCount += countDocumentWords(bodyText);
    };

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const rawLine = lines[lineIdx];

        // 1. Inside fenced code block
        if (fenceLen > 0) {
            const { spaces, index } = countLeadingIndent(rawLine);
            if (spaces <= 3) {
                let run = 0;
                while (
                    index + run < rawLine.length &&
                    rawLine.charCodeAt(index + run) === fenceChar
                ) {
                    run++;
                }
                if (
                    run >= fenceLen &&
                    rawLine.slice(index + run).trim().length === 0
                ) {
                    fenceChar = 0;
                    fenceLen = 0;
                    prevWasBlank = false;
                    continue;
                }
            }
            wordCount += countDocumentWords(rawLine);
            continue;
        }

        // 2. Inside multi-line HTML comment
        if (inHtmlComment) {
            if (rawLine.includes("-->")) {
                inHtmlComment = false;
            }
            continue;
        }

        // 3. Strip blockquote prefixes (> ...)
        let line = rawLine;
        let inBlockquote = false;
        while (true) {
            const { spaces, index } = countLeadingIndent(line);
            if (spaces <= 3 && line.charCodeAt(index) === 0x3e /* > */) {
                inBlockquote = true;
                let next = index + 1;
                if (line.charCodeAt(next) === 0x20) next++;
                line = line.slice(next);
            } else {
                break;
            }
        }

        const { spaces, index } = countLeadingIndent(line);

        // 4. Blank line
        if (index >= line.length) {
            flushParagraph();
            prevWasBlank = true;
            continue;
        }

        // 5. Indented code block (4+ spaces after blank line)
        if (spaces >= 4 && prevWasBlank && pendingPara.length === 0) {
            wordCount += countDocumentWords(line.slice(index));
            continue;
        }

        const trimmed = line.slice(index);

        // 6. Setext heading underline (only if immediately following paragraph lines)
        if (!inBlockquote && pendingPara.length > 0 && spaces <= 3) {
            const setextMatch = SETEXT_UNDERLINE_REGEX.exec(trimmed);
            if (setextMatch) {
                const level = setextMatch[1].charCodeAt(0) === 0x3d /* = */
                    ? 1
                    : 2;
                const headingContent = pendingPara.join(" ");
                pendingPara = [];
                pushHeading(level, headingContent);
                prevWasBlank = false;
                continue;
            }
        }

        // 7. Fenced code block start
        if (spaces <= 3) {
            const fenceMatch = FENCE_OPEN_REGEX.exec(trimmed);
            if (fenceMatch) {
                const marker = fenceMatch[1];
                const info = fenceMatch[2];
                const ch = marker.charCodeAt(0);
                // CommonMark: backtick fence info string cannot contain backticks
                if (ch === 0x7e /* ~ */ || !info.includes("`")) {
                    flushParagraph();
                    fenceChar = ch;
                    fenceLen = marker.length;
                    prevWasBlank = false;
                    continue;
                }
            }
        }

        // 8. HTML comment block start
        if (spaces <= 3 && trimmed.startsWith("<!--")) {
            flushParagraph();
            if (!trimmed.includes("-->")) {
                inHtmlComment = true;
            }
            prevWasBlank = false;
            continue;
        }

        // 9. ATX heading
        if (spaces <= 3 && trimmed.charCodeAt(0) === 0x23 /* # */) {
            const atxMatch = ATX_HEADING_REGEX.exec(trimmed);
            if (atxMatch) {
                flushParagraph();
                const level = atxMatch[1].length;
                const rawHeading = stripClosingAtxHashes(atxMatch[2] ?? "");
                pushHeading(level, rawHeading);
                prevWasBlank = false;
                continue;
            }
        }

        // 10. Thematic break
        if (spaces <= 3 && THEMATIC_BREAK_REGEX.test(trimmed)) {
            flushParagraph();
            prevWasBlank = false;
            continue;
        }

        // 11. GFM Table delimiter row
        if (spaces <= 3 && TABLE_DELIMITER_REGEX.test(trimmed)) {
            flushParagraph();
            prevWasBlank = false;
            continue;
        }

        // 12. Link reference definition ([id]: url)
        if (
            spaces <= 3 &&
            pendingPara.length === 0 &&
            LINK_DEF_REGEX.test(trimmed)
        ) {
            prevWasBlank = false;
            continue;
        }

        // 13. List item marker
        if (spaces <= 3) {
            const listMatch = LIST_MARKER_REGEX.exec(trimmed);
            if (listMatch) {
                flushParagraph();
                const rest = trimmed.slice(listMatch[0].length);
                if (rest.length > 0) {
                    const restAtx = ATX_HEADING_REGEX.exec(rest);
                    if (restAtx) {
                        const level = restAtx[1].length;
                        const rawHeading = stripClosingAtxHashes(
                            restAtx[2] ?? "",
                        );
                        pushHeading(level, rawHeading);
                    } else {
                        pendingPara.push(rest);
                    }
                }
                prevWasBlank = false;
                continue;
            }
        }

        // 14. Regular paragraph line (or table row)
        pendingPara.push(trimmed);
        prevWasBlank = false;
    }

    flushParagraph();

    return {
        wordCount,
        readingMinutes: calculateReadingMinutes(wordCount),
        outline,
    };
}

export function extractDocumentOutline(body: string): DocumentOutlineItem[] {
    return analyzeDocumentMarkdown(body).outline;
}
