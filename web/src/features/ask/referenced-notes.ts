/**
 * Pure parser and lossless reassembler for `@引用笔记` structured prompt blocks.
 *
 * Strictly anchored to the leading protocol header
 * `^<referenced_notes>\n[引用笔记 1] ` so ordinary user text that merely
 * discusses `<referenced_notes>` is never stripped or altered.
 */

export interface ParsedReferencedNote {
    /** Stable key for UI state and per-chip removal during edit mode. */
    id: string;
    /** 1-based index as parsed from `[引用笔记 N]`. */
    index: number;
    /** Title parsed from the note header line. */
    title: string;
    /** Clean body preview text (without trailing truncation banner). */
    body: string;
    /** Exact raw body including any truncation notice for lossless round-trip. */
    rawBody: string;
    /** Whether this note carried the truncation notice suffix. */
    truncated: boolean;
}

export interface ParsedReferencedNotesMessage {
    hasReferencedNotes: boolean;
    notes: ParsedReferencedNote[];
    userText: string;
}

const PROTOCOL_OPEN_ANCHOR = /^<referenced_notes>\r?\n(?=\[引用笔记 1\] )/;
const PROTOCOL_CLOSE_MATCH = /\r?\n<\/referenced_notes>(?:\r?\n\r?\n|\r?\n|$)/;
const NOTE_SEPARATOR = /\r?\n\r?\n---\r?\n\r?\n(?=\[引用笔记 \d+\] )/;
const NOTE_HEADER = /^\[引用笔记 (\d+)\] ([^\r\n]*)(?:\r?\n([\s\S]*))?$/;
const TRUNCATION_SUFFIX = /\r?\n\[内容已截断，仅包含前 \d+ 字符\]$/;

/**
 * Parses a user message that begins with the strict `<referenced_notes>` protocol header.
 * Returns `{ hasReferencedNotes: false, notes: [], userText: raw }` for any ordinary text
 * or malformed block so content is never silently discarded.
 */
export function parseReferencedNotesMessage(
    raw: string,
): ParsedReferencedNotesMessage {
    const openMatch = PROTOCOL_OPEN_ANCHOR.exec(raw);
    if (!openMatch) {
        return {
            hasReferencedNotes: false,
            notes: [],
            userText: raw,
        };
    }

    const afterOpen = raw.slice(openMatch[0].length);
    const closeMatch = PROTOCOL_CLOSE_MATCH.exec(afterOpen);
    if (!closeMatch) {
        return {
            hasReferencedNotes: false,
            notes: [],
            userText: raw,
        };
    }

    const innerBlock = afterOpen.slice(0, closeMatch.index);
    const userText = afterOpen.slice(closeMatch.index + closeMatch[0].length);
    const segments = innerBlock.split(NOTE_SEPARATOR);
    const notes: ParsedReferencedNote[] = [];

    for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        const headerMatch = NOTE_HEADER.exec(segment);
        if (!headerMatch) {
            return {
                hasReferencedNotes: false,
                notes: [],
                userText: raw,
            };
        }
        const index = Number(headerMatch[1]);
        if (index !== i + 1) {
            return {
                hasReferencedNotes: false,
                notes: [],
                userText: raw,
            };
        }

        const title = headerMatch[2];
        const rawBody = headerMatch[3] ?? "";
        const truncated = TRUNCATION_SUFFIX.test(rawBody);
        const body = truncated
            ? rawBody.replace(TRUNCATION_SUFFIX, "")
            : rawBody;

        notes.push({
            id: `ref-note-${index}-${title}`,
            index,
            title: title || "无标题笔记",
            body,
            rawBody,
            truncated,
        });
    }

    if (notes.length === 0) {
        return {
            hasReferencedNotes: false,
            notes: [],
            userText: raw,
        };
    }

    return {
        hasReferencedNotes: true,
        notes,
        userText,
    };
}

/**
 * Reassembles remaining referenced notes and the edited user question back into
 * the canonical `<referenced_notes>` protocol format with zero silent data loss.
 */
export function buildReferencedNotesMessage(
    notes: readonly Pick<ParsedReferencedNote, "title" | "body" | "rawBody">[],
    userText: string,
): string {
    const trimmedQuestion = userText.trim();
    if (notes.length === 0) return trimmedQuestion;

    const blocks = notes.map((note, idx) => {
        const header = `[引用笔记 ${idx + 1}] ${note.title}`;
        const bodyContent = note.rawBody || note.body.trim() || "（空笔记）";
        return `${header}\n${bodyContent}`;
    });

    const contextBlock = `<referenced_notes>\n${
        blocks.join("\n\n---\n\n")
    }\n</referenced_notes>`;

    return trimmedQuestion
        ? `${contextBlock}\n\n${trimmedQuestion}`
        : contextBlock;
}
