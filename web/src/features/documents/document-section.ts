import { analyzeDocumentMarkdown } from "./editor-content.ts";

/** Compact content discriminator. Not a permission or authorization token. */
export function readingFingerprint(value: string): string {
    let a = 2166136261;
    let b = 5381;
    for (let i = 0; i < value.length; i++) {
        const c = value.charCodeAt(i);
        a = Math.imul(a ^ c, 16777619);
        b = Math.imul(b, 33) ^ c;
    }
    return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

export function sectionAnchors(body: string) {
    const lines: number[] = [];
    const { outline } = analyzeDocumentMarkdown(body, lines);
    const offsets: number[] = [];
    let line = 0;
    let offset = 0;
    for (const match of body.matchAll(/\r\n?|\n/g)) {
        if (line === lines[offsets.length]) offsets.push(offset);
        line++;
        offset = match.index + match[0].length;
    }
    if (line === lines[offsets.length]) offsets.push(offset);
    return outline.map((item, index) => ({
        ...item,
        offset: offsets[index],
        key: readingFingerprint(
            body.slice(offsets[index], offsets[index + 1]).trim(),
        ),
    }));
}

export function resolveSection(body: string, key: string): number | null {
    const matches = sectionAnchors(body).filter((item) => item.key === key);
    return matches.length === 1 ? matches[0].index : null;
}

// Link activation can precede the asynchronous editor mount. Keep no excerpts.
let intent: {
    userId: string;
    documentId: string;
    key: string;
    until: number;
} | null = null;
const requests = new EventTarget();
export function requestSection(
    userId: string,
    documentId: string,
    key: string,
) {
    intent = { userId, documentId, key, until: Date.now() + 30000 };
    requests.dispatchEvent(new Event("section"));
}

export function listenForSection(
    userId: string,
    documentId: string,
    jump: (key: string) => void,
) {
    function receive() {
        if (intent?.documentId !== documentId || intent.userId !== userId)
            return;
        const { key, until } = intent;
        intent = null;
        if (until > Date.now()) jump(key);
    }
    requests.addEventListener("section", receive);
    receive();
    return () => requests.removeEventListener("section", receive);
}
