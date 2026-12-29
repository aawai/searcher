import { useMemo } from "react";
import { computeTextDiff } from "./editor-ai-helpers.ts";

// Tokenize the changed span only. Splitting a large unchanged prefix into
// individual characters wastes memory and hides small edits in long notes.
function difference(from: string, to: string) {
    if (from === to || from.length + to.length <= 1600)
        return computeTextDiff(from, to);
    const limit = Math.min(from.length, to.length);
    let start = 0;
    while (start < limit && from[start] === to[start]) start++;
    if (start && /[\uD800-\uDBFF]/.test(from[start - 1])) start--;
    let tail = 0;
    while (tail < limit - start && from.at(-1 - tail) === to.at(-1 - tail))
        tail++;
    if (tail && /[\uDC00-\uDFFF]/.test(from.at(-tail)!)) tail--;
    const a = from.slice(start, from.length - tail);
    const b = to.slice(start, to.length - tail);
    const changes =
        a.length + b.length > 100_000
            ? [
                  { type: "delete", text: a },
                  { type: "insert", text: b },
              ]
            : computeTextDiff(a, b);
    return [
        { type: "equal", text: from.slice(0, start) },
        ...changes,
        { type: "equal", text: from.slice(from.length - tail) },
    ];
}

export function DocumentDifference({ from, to }: { from: string; to: string }) {
    const parts = useMemo(() => difference(from, to), [from, to]);
    return (
        <div className="wrap-anywhere whitespace-pre-wrap">
            {parts.map((part, i) =>
                part.type === "delete" ? (
                    <del key={i} className="bg-[var(--danger-soft)] text-[var(--danger)]">
                        {part.text}
                    </del>
                ) : part.type === "insert" ? (
                    <ins key={i} className="bg-[var(--success-soft)] text-[var(--success)]">
                        {part.text}
                    </ins>
                ) : (
                    part.text
                ),
            )}
        </div>
    );
}
