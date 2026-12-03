/**
 * Safely appends `- [ ] <text>` to the end of a Markdown document body.
 * Returns null when `rawText` is blank after collapsing whitespace/line breaks.
 */
export function appendTaskToMarkdown(
    body: string,
    rawText: string,
): string | null {
    const clean = rawText.replace(/[\r\n]+/gu, " ").replace(/\s+/gu, " ")
        .trim();
    if (!clean) return null;
    const line = `- [ ] ${clean}`;
    if (body.length === 0) return line;
    return body.endsWith("\n") ? `${body}${line}` : `${body}\n${line}`;
}
