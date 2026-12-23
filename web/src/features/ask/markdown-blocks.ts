const OPENING_BACKTICK_FENCE_RE = /^ {0,3}(`{3,})[^`]*$/;
const OPENING_TILDE_FENCE_RE = /^ {0,3}(~{3,}).*$/;
const CLOSING_FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const LIST_MARKER_RE = /^ {0,3}(?:([-+*])|(\d{1,9})[.)])[ \t]+/;
const THEMATIC_BREAK_RE =
    /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const INDENTED_CONTINUATION_RE = /^(?: {2,}|\t)/;
const REFERENCE_DEF_RE = /^ {0,3}\[[^\]\r\n]+\]:\s+\S/;
const FOOTNOTE_RE = /\[\^[^\]\r\n]+\]/;

function matchOpeningFence(
    line: string,
): { char: "`" | "~"; length: number } | null {
    const backtick = OPENING_BACKTICK_FENCE_RE.exec(line);
    if (backtick) return { char: "`", length: backtick[1].length };
    const tilde = OPENING_TILDE_FENCE_RE.exec(line);
    if (tilde) return { char: "~", length: tilde[1].length };
    return null;
}

function isClosingFence(
    line: string,
    fenceChar: "`" | "~",
    fenceLength: number,
): boolean {
    const match = CLOSING_FENCE_RE.exec(line);
    if (!match) return false;
    const marker = match[1];
    return marker[0] === fenceChar && marker.length >= fenceLength;
}

function detectListKind(line: string): "ul" | "ol" | null {
    if (THEMATIC_BREAK_RE.test(line)) return null;
    const match = LIST_MARKER_RE.exec(line);
    if (!match) return null;
    return match[2] ? "ol" : "ul";
}

/**
 * Splits markdown into top-level blocks so completed blocks stay memoized
 * during streaming while only the active trailing block re-parses.
 * Falls back to a single block when cross-block reference links or footnotes
 * appear outside fenced code blocks.
 */
export function splitMarkdownBlocks(text: string): string[] {
    const normalized = text.replace(/\r\n?/g, "\n");
    if (normalized.length === 0) return [];

    const lines = normalized.split("\n");
    const blocks: string[] = [];
    let currentLines: string[] = [];
    let pendingBlankLines: string[] = [];
    let fenceChar: "`" | "~" | null = null;
    let fenceLength = 0;
    let currentBlockListKind: "ul" | "ol" | null = null;
    let hasCrossBlockRef = false;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const lineWithNewline = i < lines.length - 1 ? `${line}\n` : line;
        if (i === lines.length - 1 && line === "") {
            continue;
        }

        if (fenceChar !== null) {
            currentLines.push(lineWithNewline);
            if (isClosingFence(line, fenceChar, fenceLength)) {
                fenceChar = null;
                fenceLength = 0;
            }
            continue;
        }

        if (line.trim() === "") {
            if (currentLines.length > 0) {
                pendingBlankLines.push(lineWithNewline);
            }
            continue;
        }

        if (REFERENCE_DEF_RE.test(line) || FOOTNOTE_RE.test(line)) {
            hasCrossBlockRef = true;
        }

        const lineListKind = detectListKind(line);
        if (pendingBlankLines.length > 0) {
            const keepInSameBlock = currentBlockListKind !== null && (
                INDENTED_CONTINUATION_RE.test(line) ||
                lineListKind === currentBlockListKind
            );
            currentLines.push(...pendingBlankLines);
            pendingBlankLines = [];
            if (!keepInSameBlock) {
                blocks.push(currentLines.join(""));
                currentLines = [];
                currentBlockListKind = null;
            }
        }

        const openingFence = matchOpeningFence(line);
        if (openingFence) {
            fenceChar = openingFence.char;
            fenceLength = openingFence.length;
        } else if (
            currentLines.length === 0 ||
            (currentBlockListKind === null && lineListKind !== null)
        ) {
            currentBlockListKind = lineListKind;
        }
        currentLines.push(lineWithNewline);
    }

    if (hasCrossBlockRef) return [normalized];
    if (pendingBlankLines.length > 0) {
        currentLines.push(...pendingBlankLines);
    }
    if (currentLines.length > 0) {
        blocks.push(currentLines.join(""));
    }
    return blocks;
}
