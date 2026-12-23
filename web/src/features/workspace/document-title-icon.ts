const GRAPHEME_SEGMENTER = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

const PICTOGRAPHIC_RE =
    /(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F|\p{Regional_Indicator}{2})/u;

export interface TitleIconSplit {
    emoji: string | null;
    text: string;
}

/** Splits a leading emoji grapheme from a document title when remaining text is non-empty. */
export function splitLeadingEmoji(title: string): TitleIconSplit {
    if (!title) return { emoji: null, text: title };
    const first = GRAPHEME_SEGMENTER
        ? GRAPHEME_SEGMENTER.segment(title)[Symbol.iterator]().next().value
            ?.segment
        : Array.from(title)[0];
    if (!first || !PICTOGRAPHIC_RE.test(first)) {
        return { emoji: null, text: title };
    }
    const rest = title.slice(first.length).trimStart();
    if (!rest) return { emoji: null, text: title };
    return { emoji: first, text: rest };
}
