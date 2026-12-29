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
const HTML_SEPARATOR_TAG_REGEX = /^(?:\/(?:td|th|tr|p|div|li|h[1-6])|br)\b/i;

const isAsciiAlnum = (code: number) =>
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a);

const isAsciiPunctuation = (code: number) =>
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e);

function countRun(text: string, start: number, code: number): number {
    let run = 0;
    while (start + run < text.length && text.charCodeAt(start + run) === code) {
        run++;
    }
    return run;
}

function isCjkCodePoint(code: number, text: string, index: number): number {
    if (
        (code >= 0x4e00 && code <= 0x9fff) ||
        (code >= 0x3400 && code <= 0x4dbf) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0x3041 && code <= 0x3096) ||
        (code >= 0x30a1 && code <= 0x30fa)
    ) return 1;
    if (code < 0x1100 || (code >= 0x2000 && code < 0x2e80)) return 0;
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
        return CJK_SINGLE_CHAR_REGEX.test(text.slice(index, index + 2))
            ? 2
            : -2;
    }
    return CJK_SINGLE_CHAR_REGEX.test(text[index]) ? 1 : 0;
}

/** Deterministic single-pass word count: CJK chars + tokenized alphanumeric words. */
export function countDocumentWords(text: string): number {
    const len = text.length;
    let count = 0;
    let i = 0;
    while (i < len) {
        const code = text.charCodeAt(i);
        if (isAsciiAlnum(code)) {
            count++;
            i++;
            while (i < len && isAsciiAlnum(text.charCodeAt(i))) i++;
            if (
                i + 1 < len &&
                (text.charCodeAt(i) === 0x27 ||
                    text.charCodeAt(i) === 0x2019) &&
                isAsciiAlnum(text.charCodeAt(i + 1))
            ) {
                i += 2;
                while (i < len && isAsciiAlnum(text.charCodeAt(i))) i++;
            }
            continue;
        }
        if (code >= 0x1100) {
            const step = isCjkCodePoint(code, text, i);
            if (step !== 0) {
                if (step > 0) count++;
                i += Math.abs(step);
                continue;
            }
        }
        i++;
    }
    return count;
}

export const calculateReadingMinutes = (wordCount: number): number =>
    wordCount <= 0 ? 0 : Math.max(1, Math.ceil(wordCount / 300));

function findClosingBackticks(
    text: string,
    start: number,
    count: number,
): number {
    let i = start;
    while (i < text.length) {
        if (text.charCodeAt(i) === 0x60) {
            const run = countRun(text, i, 0x60);
            if (run === count) return i;
            i += run;
        } else {
            i++;
        }
    }
    return -1;
}

function findMatchingDelim(
    text: string,
    openIndex: number,
    openCode: number,
    closeCode: number,
    skipCodeSpans: boolean,
): number {
    let depth = 0;
    for (let i = openIndex; i < text.length; i++) {
        const ch = text.charCodeAt(i);
        if (ch === 0x5c) {
            i++;
            continue;
        }
        if (skipCodeSpans && ch === 0x60) {
            const ticks = countRun(text, i, 0x60);
            const closeIdx = findClosingBackticks(text, i + ticks, ticks);
            i = (closeIdx !== -1 ? closeIdx : i) + ticks - 1;
            continue;
        }
        if (ch === openCode) depth++;
        else if (ch === closeCode && --depth === 0) return i;
    }
    return -1;
}

/** Matches `[label](dest)` or `[label][ref]` starting at `openBracket`. */
function matchBracketLink(
    text: string,
    openBracket: number,
): { closeBracket: number; end: number } | null {
    const closeBracket = findMatchingDelim(text, openBracket, 0x5b, 0x5d, true);
    if (closeBracket === -1) return null;
    const next = closeBracket + 1;
    if (next >= text.length) return null;
    const nextCode = text.charCodeAt(next);
    if (nextCode === 0x28) {
        const closeParen = findMatchingDelim(text, next, 0x28, 0x29, false);
        return closeParen !== -1 ? { closeBracket, end: closeParen + 1 } : null;
    }
    if (nextCode === 0x5b) {
        const closeRef = findMatchingDelim(text, next, 0x5b, 0x5d, true);
        return closeRef !== -1 ? { closeBracket, end: closeRef + 1 } : null;
    }
    return null;
}

function stripInlineMarkdown(text: string, keepHtml = false): string {
    const len = text.length;
    let out = "";
    let i = 0;
    while (i < len) {
        const code = text.charCodeAt(i);
        if (
            code === 0x5c && i + 1 < len &&
            isAsciiPunctuation(text.charCodeAt(i + 1))
        ) {
            out += text[i + 1];
            i += 2;
            continue;
        }
        if (code === 0x60) {
            const ticks = countRun(text, i, 0x60);
            const closeIdx = findClosingBackticks(text, i + ticks, ticks);
            if (closeIdx !== -1) {
                let inner = text.slice(i + ticks, closeIdx);
                if (
                    inner.length >= 2 && inner.startsWith(" ") &&
                    inner.endsWith(" ") && inner.trim().length > 0
                ) inner = inner.slice(1, -1);
                out += inner;
                i = closeIdx + ticks;
            } else {
                out += text.slice(i, i + ticks);
                i += ticks;
            }
            continue;
        }
        if (code === 0x21 && i + 1 < len && text.charCodeAt(i + 1) === 0x5b) {
            const match = matchBracketLink(text, i + 1);
            if (match) {
                i = match.end;
                continue;
            }
        }
        if (code === 0x5b) {
            const match = matchBracketLink(text, i);
            if (match) {
                out += stripInlineMarkdown(
                    text.slice(i + 1, match.closeBracket),
                    keepHtml,
                );
                i = match.end;
                continue;
            }
        }
        if (code === 0x3c) {
            const rest = text.slice(i + 1);
            const autoMatch = AUTOLINK_REGEX.exec(rest);
            if (autoMatch) {
                out += autoMatch[0].slice(0, -1);
                i += 1 + autoMatch[0].length;
                continue;
            }
            const htmlMatch = HTML_TAG_REGEX.exec(rest);
            if (htmlMatch) {
                if (keepHtml) out += "<" + htmlMatch[0];
                else if (HTML_SEPARATOR_TAG_REGEX.test(htmlMatch[0])) {
                    out += " ";
                }
                i += 1 + htmlMatch[0].length;
                continue;
            }
        }
        if (code === 0x2a || code === 0x5f || code === 0x7e) {
            const run = countRun(text, i, code);
            const intraword = code === 0x5f && i > 0 && i + run < len &&
                isAsciiAlnum(text.charCodeAt(i - 1)) &&
                isAsciiAlnum(text.charCodeAt(i + run));
            if (intraword || (code === 0x7e && run > 2)) {
                out += text.slice(i, i + run);
            }
            i += run;
            continue;
        }
        out += text[i++];
    }
    return out;
}

function stripClosingAtxHashes(content: string): string {
    const trimmed = content.trimEnd();
    if (!trimmed.endsWith("#")) return trimmed;
    let end = trimmed.length;
    while (end > 0 && trimmed.charCodeAt(end - 1) === 0x23) end--;
    if (end === 0) return "";
    const before = trimmed.charCodeAt(end - 1);
    return before === 0x20 || before === 0x09
        ? trimmed.slice(0, end).trimEnd()
        : trimmed;
}

function countLeadingIndent(line: string): { spaces: number; index: number } {
    let spaces = 0;
    let index = 0;
    while (index < line.length) {
        const ch = line.charCodeAt(index);
        if (ch === 0x20) spaces++;
        else if (ch === 0x09) spaces += 4 - (spaces % 4);
        else break;
        index++;
    }
    return { spaces, index };
}

/** Single-pass analysis: word count (syntax excluded), reading minutes, and H1-H6 outline. */
export function analyzeDocumentMarkdown(
    body: string,
    headingLines?: number[],
): DocumentAnalysis {
    if (!body || typeof body !== "string" || !body.trim()) {
        return { wordCount: 0, readingMinutes: 0, outline: [] };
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
        wordCount += countDocumentWords(stripInlineMarkdown(raw, false));
    };

    let lineNumber = -1;
    const pushHeading = (level: number, rawContent: string) => {
        headingLines?.push(lineNumber - pendingPara.length);
        const headingText = stripInlineMarkdown(rawContent, true).trim();
        const isEmpty = headingText.length === 0 ||
            MARKDOWN_SYNTAX_ONLY_REGEX.test(headingText);
        outline.push({
            level,
            text: isEmpty ? "未命名标题" : headingText,
            index: headingIndex++,
        });
        wordCount += countDocumentWords(stripInlineMarkdown(rawContent, false));
    };

    const tryPushAtx = (text: string): boolean => {
        const match = ATX_HEADING_REGEX.exec(text);
        if (!match) return false;
        pushHeading(match[1].length, stripClosingAtxHashes(match[2] ?? ""));
        return true;
    };

    for (const rawLine of lines) {
        lineNumber++;
        if (fenceLen > 0) {
            const { spaces, index } = countLeadingIndent(rawLine);
            if (spaces <= 3) {
                const run = countRun(rawLine, index, fenceChar);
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
        if (inHtmlComment) {
            if (rawLine.includes("-->")) inHtmlComment = false;
            continue;
        }

        let line = rawLine;
        let inBlockquote = false;
        while (true) {
            const { spaces, index } = countLeadingIndent(line);
            if (spaces <= 3 && line.charCodeAt(index) === 0x3e) {
                inBlockquote = true;
                const next = index + 1 +
                    (line.charCodeAt(index + 1) === 0x20 ? 1 : 0);
                line = line.slice(next);
            } else break;
        }

        const { spaces, index } = countLeadingIndent(line);
        if (index >= line.length) {
            flushParagraph();
            prevWasBlank = true;
            continue;
        }
        if (spaces >= 4 && prevWasBlank && pendingPara.length === 0) {
            wordCount += countDocumentWords(line.slice(index));
            continue;
        }

        const trimmed = line.slice(index);
        if (!inBlockquote && pendingPara.length > 0 && spaces <= 3) {
            const setext = SETEXT_UNDERLINE_REGEX.exec(trimmed);
            if (setext) {
                const content = pendingPara.join(" ");
                pushHeading(setext[1].charCodeAt(0) === 0x3d ? 1 : 2, content);
                pendingPara = [];
                prevWasBlank = false;
                continue;
            }
        }
        if (spaces <= 3) {
            const fence = FENCE_OPEN_REGEX.exec(trimmed);
            if (fence) {
                const ch = fence[1].charCodeAt(0);
                if (ch === 0x7e || !fence[2].includes("`")) {
                    flushParagraph();
                    fenceChar = ch;
                    fenceLen = fence[1].length;
                    prevWasBlank = false;
                    continue;
                }
            }
            if (trimmed.startsWith("<!--")) {
                flushParagraph();
                if (!trimmed.includes("-->")) inHtmlComment = true;
                prevWasBlank = false;
                continue;
            }
            if (
                trimmed.charCodeAt(0) === 0x23 &&
                ATX_HEADING_REGEX.test(trimmed)
            ) {
                flushParagraph();
                tryPushAtx(trimmed);
                prevWasBlank = false;
                continue;
            }
            if (
                THEMATIC_BREAK_REGEX.test(trimmed) ||
                TABLE_DELIMITER_REGEX.test(trimmed)
            ) {
                flushParagraph();
                prevWasBlank = false;
                continue;
            }
            if (pendingPara.length === 0 && LINK_DEF_REGEX.test(trimmed)) {
                prevWasBlank = false;
                continue;
            }
            const listMatch = LIST_MARKER_REGEX.exec(trimmed);
            if (listMatch) {
                flushParagraph();
                const rest = trimmed.slice(listMatch[0].length);
                if (rest.length > 0 && !tryPushAtx(rest)) {
                    pendingPara.push(rest);
                }
                prevWasBlank = false;
                continue;
            }
        }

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

export const extractDocumentOutline = (body: string): DocumentOutlineItem[] =>
    analyzeDocumentMarkdown(body).outline;
