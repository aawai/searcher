import type { Node } from "@milkdown/prose/model";
import { readingFingerprint } from "./document-section.ts";
import { deviceStorage } from "./device-preferences.ts";

export interface ReadingPoint {
    version: number;
    fingerprint: string;
    source: boolean;
    section: string;
    position: number;
    offset: number;
    anchor: number;
    head: number;
    focused: boolean;
}

export function readPoint(key: string): ReadingPoint | undefined {
    try {
        const raw = deviceStorage()?.getItem(key);
        if (!raw || raw.length > 512) return;
        const point = JSON.parse(raw);
        if (
            point &&
            typeof point.section === "string" &&
            typeof point.fingerprint === "string" &&
            typeof point.source === "boolean" &&
            typeof point.focused === "boolean" &&
            Number.isFinite(point.offset) &&
            [point.anchor, point.head, point.version, point.position].every(
                (v) => Number.isSafeInteger(v) && v >= 0,
            )
        )
            return point;
    } catch {
        // Invalid or inaccessible local preferences must not block opening a note.
    }
}

export function storePoint(key: string, point?: ReadingPoint) {
    try {
        const storage = deviceStorage();
        if (point) storage?.setItem(key, JSON.stringify(point));
        else storage?.removeItem(key);
    } catch {
        // The current window still has its own visit, even without storage.
    }
}

export interface ReadingHeading {
    pos: number;
    level: number;
    text: string;
    key: string;
}

const projections = new WeakMap<Node, ReadingHeading[]>();
export function readingHeadings(doc: Node): ReadingHeading[] {
    const cached = projections.get(doc);
    if (cached) return cached;
    const result: ReadingHeading[] = [];
    doc.descendants((node, pos) => {
        if (node.type.name === "heading") {
            result.push({
                pos,
                level: node.attrs.level,
                text: node.textContent,
                key: "",
            });
        }
        return !node.isTextblock;
    });
    const firstByContext = new Map<string, ReadingHeading>();
    for (let i = 0; i < result.length; i++) {
        const item = result[i];
        const end = Math.min(
            result[i + 1]?.pos ?? doc.content.size,
            item.pos + 192,
        );
        item.key = readingFingerprint(
            `${item.level}:${item.text}:${doc.textBetween(item.pos, end, "\n", "\uFFFC")}`,
        );
        // An ambiguous old target must not become a link to the survivor
        // merely because one of two identical sections was later removed.
        const prior = firstByContext.get(item.key);
        if (prior) {
            prior.key = "";
            item.key = "";
        } else firstByContext.set(item.key, item);
    }
    projections.set(doc, result);
    return result;
}

export function headingAt(headings: ReadingHeading[], position: number) {
    let lo = 0;
    let hi = headings.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (headings[mid].pos <= position) lo = mid + 1;
        else hi = mid;
    }
    return lo - 1;
}

export function confirmReadingPoint(
    point: ReadingPoint,
    version: number,
    fingerprint: string,
    headings: ReadingHeading[],
    size: number,
) {
    const exact =
        version === point.version && fingerprint === point.fingerprint;
    const index = headingAt(headings, point.position);
    if (
        exact &&
        point.position <= size &&
        point.section === (headings[index]?.key ?? "")
    ) {
        return { position: point.position, exact: true };
    }
    if (!point.section) return null;
    const candidates = headings.filter((item) => item.key === point.section);
    return candidates.length === 1
        ? { position: candidates[0].pos + 1, exact: false }
        : null;
}
