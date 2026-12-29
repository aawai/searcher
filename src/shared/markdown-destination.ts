// mdast images expose only flattened alt text, not its source boundary.
function imageLabelEnd(body: string, start: number, end: number) {
    let depth = 1;
    for (let i = start + 2; i < end; i++) {
        if (body[i] === "\\") i++;
        else if (body[i] === "[") depth++;
        else if (body[i] === "]" && --depth === 0) return i;
    }
    return end;
}

// Scan the source delimiters: &rpar; contributes a URL character but
// cannot close a Markdown destination, and an entity may decode to many bytes.
function destinationEnd(body: string, start: number, end: number) {
    const enclosed = body[start - 1] === "<";
    let depth = 0;
    for (let i = start; i < end; i++) {
        const char = body[i];
        if (char === "\\" && /[\\()<>]/.test(body[i + 1])) i++;
        else if (enclosed) {
            if (char === ">") return i;
        } else if (char === "(") depth++;
        else if (char === ")" && depth-- === 0) return i;
        else if (/[ \t\r\n]/.test(char)) return i;
    }
    return end;
}

/** Locate a parsed destination in raw Markdown without decoding its label or title. */
export function markdownDestinationRange(
    body: string,
    type: "link" | "image" | "definition",
    start: number,
    end: number,
    labelEnd?: number,
) {
    const offset =
        type === "link"
            ? (labelEnd ?? start + 1)
            : type === "image"
              ? imageLabelEnd(body, start, end)
              : start;
    const pattern =
        type === "definition"
            ? /^(?:\\.|[^\]\\])*\]:\s*<?/
            : /^\]\(\s*<?/;
    const marker = pattern.exec(body.slice(offset, end));
    if (!marker) return;
    const at = offset + marker[0].length;
    return { start: at, end: destinationEnd(body, at, end) };
}
