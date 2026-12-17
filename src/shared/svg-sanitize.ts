/**
 * SVG Sanitizer without external heavyweight dependencies.
 * Removes script, object, embed, iframe, foreignObject, inline event handlers (on*),
 * javascript: / data: URL attributes, and XML entities/DOCTYPE attacks.
 * Also ensures the opening <svg> tag declares the standard SVG XML namespace so
 * sandboxed <img src="blob:..."> rendering never produces a blank frame.
 */

const DANGEROUS_TAGS = [
    "script",
    "iframe",
    "object",
    "embed",
    "foreignobject",
    "use",
    "applet",
    "meta",
    "link",
    "base",
];

export function sanitizeSvg(svgContent: string): string {
    const trimmed = svgContent.trim();
    if (!trimmed.toLowerCase().includes("<svg")) {
        throw new Error("SVG 图片格式无效");
    }

    // 1. Remove XML declarations and DOCTYPE (protect against XXE)
    let sanitized = trimmed
        .replace(/<\?xml[\s\S]*?\?>/gi, "")
        .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
        .replace(/<!--[\s\S]*?-->/g, "");

    // 2. Remove dangerous tags and their content
    for (const tag of DANGEROUS_TAGS) {
        // Tag with body: <tag ...>...</tag>
        const bodyRegex = new RegExp(
            `<${tag}[^>]*>[\\s\\S]*?<\\/${tag}>`,
            "gi",
        );
        sanitized = sanitized.replace(bodyRegex, "");
        // Self-closing tag: <tag ... />
        const selfCloseRegex = new RegExp(`<${tag}[^>]*\\/?>`, "gi");
        sanitized = sanitized.replace(selfCloseRegex, "");
    }

    // 3. Remove inline event handlers (e.g. onclick, onload, onerror, onmouseover, etc.)
    sanitized = sanitized.replace(
        /\s+on[a-z]+(\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))/gi,
        "",
    );

    // 4. Remove javascript: or vbscript: or data: in href/xlink:href/src
    sanitized = sanitized.replace(
        /\s+(?:xlink:)?href\s*=\s*(['"])\s*(?:javascript|vbscript|data):[\s\S]*?\1/gi,
        "",
    );
    sanitized = sanitized.replace(
        /\s+src\s*=\s*(['"])\s*(?:javascript|vbscript|data):[\s\S]*?\1/gi,
        "",
    );

    // Ensure it still contains a valid <svg> tag
    if (!sanitized.toLowerCase().includes("<svg")) {
        throw new Error("SVG 图片不含可显示的图形内容");
    }

    // 5. Ensure opening <svg> tag has xmlns="http://www.w3.org/2000/svg"
    sanitized = sanitized.replace(/<svg\b([^>]*)>/i, (full, attrs: string) => {
        if (/\bxmlns\s*=/i.test(attrs)) return full;
        return `<svg xmlns="http://www.w3.org/2000/svg"${attrs}>`;
    });

    return sanitized.trim();
}
