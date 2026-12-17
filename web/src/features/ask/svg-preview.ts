import { sanitizeSvg } from "@shared/svg-sanitize.ts";

const SVG_CLOSING_TAG_RE = /<\/svg\s*>$/i;
const SVG_START_RE = /^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg\b/i;

/**
 * Returns true only when a fenced code block contains a complete, closed SVG
 * document. Prevents premature rendering while an assistant response is still
 * streaming.
 */
export function isCompleteSvgCode(lang: string, code: string): boolean {
    const normalizedLang = lang.trim().toLowerCase();
    const trimmed = code.trim();
    if (!trimmed) return false;
    if (!SVG_CLOSING_TAG_RE.test(trimmed)) return false;

    if (normalizedLang === "svg") {
        return /<svg\b/i.test(trimmed);
    }
    if (normalizedLang === "" || normalizedLang === "xml") {
        return SVG_START_RE.test(trimmed);
    }
    return false;
}

/**
 * Sanitizes a completed SVG code block for sandboxed <img src="blob:...">
 * preview. Returns { ok: false } for incomplete, non-SVG, or invalid markup.
 */
export function prepareSvgPreview(
    lang: string,
    code: string,
): { ok: true; sanitized: string } | { ok: false } {
    if (!isCompleteSvgCode(lang, code)) return { ok: false };
    try {
        const sanitized = sanitizeSvg(code);
        if (!SVG_CLOSING_TAG_RE.test(sanitized)) return { ok: false };
        return { ok: true, sanitized };
    } catch {
        return { ok: false };
    }
}
