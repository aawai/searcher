import { SHARE_QUOTE_MAX_LENGTH } from "./share-capture.ts";

/**
 * Validates and normalizes an origin for the web clipper bookmarklet.
 * Only `http:` and `https:` origins without embedded credentials are allowed.
 */
export function normalizeClipperOrigin(rawOrigin: string): string | null {
    const trimmed = rawOrigin.trim();
    if (!trimmed) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return null;
        }
        if (parsed.username || parsed.password) {
            return null;
        }
        return parsed.origin;
    } catch {
        return null;
    }
}

/**
 * Builds a compact `javascript:` bookmarklet URL targeting `<origin>/share`.
 * The script reads `document.title`, `location.href`, and the active selection,
 * encodes them via `URLSearchParams`, and opens Searcher's `/share` capture
 * route in a new tab without navigating or mutating the current page.
 */
export function buildWebClipperBookmarklet(
    rawOrigin: string,
    append = false,
): string | null {
    const origin = normalizeClipperOrigin(rawOrigin);
    if (!origin) return null;

    const encodedOrigin = JSON.stringify(origin);
    const body = [
        `const u=new URL("/share",${encodedOrigin});`,
        append ? `u.searchParams.set("mode","append");` : "",
        `const s=(window.getSelection?String(window.getSelection()):"").trim().slice(0,${SHARE_QUOTE_MAX_LENGTH});`,
        `u.searchParams.set("title",document.title||"");`,
        `u.searchParams.set("url",location.href||"");`,
        `if(s)u.searchParams.set("quote",s);`,
        `window.open(u.toString(),"_blank","noopener,noreferrer");`,
    ].join("");

    return `javascript:(()=>{${body}})()`;
}
