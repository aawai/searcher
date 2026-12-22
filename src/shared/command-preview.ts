export const PRIMARY_COMMAND_MAX_LENGTH = 500;
export const PRIMARY_COMMAND_LANG_MAX_LENGTH = 24;

export function normalizeCodeLang(
    raw: string | null | undefined,
): string | null {
    if (!raw || typeof raw !== "string") return null;
    const clean = raw.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
    if (!clean) return null;
    return clean.slice(0, PRIMARY_COMMAND_LANG_MAX_LENGTH);
}

function isCommentOnlyLine(line: string, lang: string | null): boolean {
    if (line.startsWith("#!") || line.startsWith("#")) {
        return !line.startsWith("#include") && !line.startsWith("#!");
    }
    if (line.startsWith("//")) return true;
    if (
        (lang === "sql" || lang === "lua" || lang === "haskell" ||
            lang === "hs") &&
        line.startsWith("--")
    ) {
        return true;
    }
    if (line.startsWith("-- ")) return true;
    return false;
}

/** Returns the first non-comment executable line of a snippet command (zero markdown dependencies). */
export function firstCommandPreviewLine(
    code: string,
    lang: string | null = null,
): string {
    const lines = code.split(/\r?\n/u).map((line) => line.trim()).filter(
        Boolean,
    );
    if (lines.length === 0) return "";
    const executable = lines.find((line) => !isCommentOnlyLine(line, lang));
    return executable ?? lines[0];
}
