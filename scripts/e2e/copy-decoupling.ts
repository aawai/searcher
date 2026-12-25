import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

async function walkTsFiles(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...await walkTsFiles(fullPath));
        } else if (entry.isFile() && entry.name.endsWith(".ts")) {
            out.push(fullPath);
        }
    }
    return out;
}

export interface CopyViolation {
    file: string;
    line: number;
    kind:
        | "getByRole-name"
        | "getByText"
        | "getByLabel"
        | "getByPlaceholder"
        | "getByTitle"
        | "hasText"
        | "has-text"
        | "aria-label-selector"
        | "empty-exemption-reason";
    snippet: string;
}

const CJK_RE = /[\u4e00-\u9fff]/;
const EXEMPTION_RE = /\/\/\s*e2e-copy-ok\s*:(.*)/;

const SKIP_PREFIXES = ["fixtures/", "data/"];

function normalizePath(path: string): string {
    return path.replaceAll("\\", "/");
}

function shouldSkipPath(relPath: string, root: string): boolean {
    const normalizedRoot = normalizePath(root).replace(/\/+$/, "");
    const relToRoot = relPath.startsWith(`${normalizedRoot}/`)
        ? relPath.slice(normalizedRoot.length + 1)
        : relPath;
    return SKIP_PREFIXES.some((prefix) => relToRoot.startsWith(prefix));
}

/**
 * Extracts the raw expression assigned to the `name:` property inside an
 * options object, respecting quotes, template strings, regex literals (including
 * `{m,n}` quantifiers and character classes), and nested parentheses/braces.
 */
function extractNameValue(text: string): string | null {
    const keyRe = /\bname\s*:\s*/g;
    let m: RegExpExecArray | null;
    while ((m = keyRe.exec(text)) !== null) {
        let i = m.index + m[0].length;
        const start = i;
        let depth = 0;
        let inSingle = false;
        let inDouble = false;
        let inTemplate = false;
        let inRegex = false;
        let inCharClass = false;
        for (; i < text.length; i++) {
            const ch = text[i];
            const prev = i > start ? text[i - 1] : "";
            if (inRegex) {
                if (prev === "\\") continue;
                if (ch === "[") inCharClass = true;
                else if (ch === "]") inCharClass = false;
                else if (ch === "/" && !inCharClass) inRegex = false;
                continue;
            }
            if (inSingle) {
                if (prev !== "\\" && ch === "'") inSingle = false;
                continue;
            }
            if (inDouble) {
                if (prev !== "\\" && ch === '"') inDouble = false;
                continue;
            }
            if (inTemplate) {
                if (prev !== "\\" && ch === "`") inTemplate = false;
                continue;
            }
            if (ch === "'") inSingle = true;
            else if (ch === '"') inDouble = true;
            else if (ch === "`") inTemplate = true;
            else if (ch === "/" && i === start) inRegex = true;
            else if (ch === "(" || ch === "{" || ch === "[") depth++;
            else if (ch === ")" || ch === "}" || ch === "]") {
                if (depth === 0) break;
                depth--;
            } else if (ch === "," && depth === 0) {
                break;
            }
        }
        return text.slice(start, i).trim();
    }
    return null;
}

function stripLineComment(line: string): string {
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        const prev = i > 0 ? line[i - 1] : "";
        if (prev === "\\") continue;
        if (!inDouble && !inTemplate && ch === "'") inSingle = !inSingle;
        else if (!inSingle && !inTemplate && ch === '"') inDouble = !inDouble;
        else if (!inSingle && !inDouble && ch === "`") inTemplate = !inTemplate;
        else if (!inSingle && !inDouble && !inTemplate && ch === "/" && line[i + 1] === "/") {
            return line.slice(0, i);
        }
    }
    return line;
}

/**
 * Checks whether a call starting at `startLine` has a valid `// e2e-copy-ok: <reason>`
 * exemption on any line of the call or the immediately preceding line.
 */
function checkExemption(
    lines: readonly string[],
    startIdx: number,
    endIdx: number,
): "valid" | "empty" | "none" {
    const checkLine = (idx: number): "valid" | "empty" | "none" => {
        if (idx < 0 || idx >= lines.length) return "none";
        const match = EXEMPTION_RE.exec(lines[idx]);
        if (!match) return "none";
        return match[1].trim().length > 0 ? "valid" : "empty";
    };
    const prev = checkLine(startIdx - 1);
    if (prev !== "none") return prev;
    for (let i = startIdx; i <= endIdx; i++) {
        const cur = checkLine(i);
        if (cur !== "none") return cur;
    }
    return "none";
}

function collectBalancedCall(
    lines: readonly string[],
    startIdx: number,
    openCol: number,
): { text: string; endIdx: number } {
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    const parts: string[] = [];
    const maxEnd = Math.min(lines.length - 1, startIdx + 12);

    for (let i = startIdx; i <= maxEnd; i++) {
        const raw = stripLineComment(lines[i]);
        const slice = i === startIdx ? raw.slice(openCol) : raw;
        parts.push(slice);
        for (let j = 0; j < slice.length; j++) {
            const ch = slice[j];
            const prev = j > 0 ? slice[j - 1] : "";
            if (prev === "\\") continue;
            if (!inDouble && !inTemplate && ch === "'") inSingle = !inSingle;
            else if (!inSingle && !inTemplate && ch === '"') inDouble = !inDouble;
            else if (!inSingle && !inDouble && ch === "`") inTemplate = !inTemplate;
            else if (!inSingle && !inDouble && !inTemplate) {
                if (ch === "(") depth++;
                else if (ch === ")") {
                    depth--;
                    if (depth === 0) {
                        return { text: parts.join(" "), endIdx: i };
                    }
                }
            }
        }
    }
    return { text: parts.join(" "), endIdx: maxEnd };
}

function matchQuotedOrRegexCjk(text: string): boolean {
    const literalRe = /(["'`])(?:\\.|(?!\1).)*\1|\/(?:\\.|[^/\n])+\/[a-z]*/g;
    let m: RegExpExecArray | null;
    while ((m = literalRe.exec(text)) !== null) {
        if (CJK_RE.test(m[0])) return true;
    }
    return false;
}

const CALL_PATTERNS: ReadonlyArray<{
    kind: CopyViolation["kind"];
    regex: RegExp;
    requireNameProp?: boolean;
}> = [
    { kind: "getByRole-name", regex: /\.getByRole\s*\(/g, requireNameProp: true },
    { kind: "getByText", regex: /\.getByText\s*\(/g },
    { kind: "getByLabel", regex: /\.getByLabel\s*\(/g },
    { kind: "getByPlaceholder", regex: /\.getByPlaceholder\s*\(/g },
    { kind: "getByTitle", regex: /\.getByTitle\s*\(/g },
];

export function scanE2eCopySource(
    file: string,
    source: string,
): CopyViolation[] {
    const lines = source.split("\n");
    const violations: CopyViolation[] = [];
    const seen = new Set<string>();
    const push = (
        line: number,
        kind: CopyViolation["kind"],
        snippet: string,
    ) => {
        const key = `${line}:${kind}`;
        if (seen.has(key)) return;
        seen.add(key);
        violations.push({
            file: normalizePath(file),
            line,
            kind,
            snippet: snippet.replace(/\s+/g, " ").trim().slice(0, 100),
        });
    };

    let inBlockComment = false;
    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const trimmed = rawLine.trim();

        // Catch standalone empty exemptions immediately.
        const ex = EXEMPTION_RE.exec(rawLine);
        if (ex && ex[1].trim().length === 0) {
            push(i + 1, "empty-exemption-reason", rawLine);
            continue;
        }

        if (inBlockComment) {
            if (trimmed.includes("*/")) inBlockComment = false;
            continue;
        }
        if (trimmed.startsWith("/*")) {
            if (!trimmed.includes("*/")) inBlockComment = true;
            continue;
        }
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;

        const code = stripLineComment(rawLine);
        if (!code.trim()) continue;

        // 1. Locator helper calls (single-line and multi-line)
        for (const { kind, regex, requireNameProp } of CALL_PATTERNS) {
            regex.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = regex.exec(code)) !== null) {
                const openCol = match.index + match[0].length - 1;
                const { text, endIdx } = collectBalancedCall(lines, i, openCol);
                if (requireNameProp) {
                    const nameValue = extractNameValue(text);
                    if (!nameValue || !CJK_RE.test(nameValue)) continue;
                } else {
                    if (!matchQuotedOrRegexCjk(text)) continue;
                }
                const exemption = checkExemption(lines, i, endIdx);
                if (exemption === "valid") continue;
                if (exemption === "empty") {
                    push(i + 1, "empty-exemption-reason", text);
                } else {
                    push(i + 1, kind, text);
                }
            }
        }

        // 2. hasText option property
        if (/\bhasText\s*:/.test(code) && CJK_RE.test(code)) {
            const exemption = checkExemption(lines, i, i);
            if (exemption === "none") {
                push(i + 1, "hasText", code);
            } else if (exemption === "empty") {
                push(i + 1, "empty-exemption-reason", code);
            }
        } else if (/\bhasText\s*:\s*$/.test(code.trim()) && i + 1 < lines.length) {
            const nextCode = stripLineComment(lines[i + 1]);
            if (CJK_RE.test(nextCode)) {
                const exemption = checkExemption(lines, i, i + 1);
                if (exemption === "none") {
                    push(i + 1, "hasText", `${code} ${nextCode}`);
                } else if (exemption === "empty") {
                    push(i + 1, "empty-exemption-reason", `${code} ${nextCode}`);
                }
            }
        }

        // 3. CSS :has-text(...) with Chinese literal
        if (/:has-text\s*\(/.test(code) && CJK_RE.test(code)) {
            const exemption = checkExemption(lines, i, i);
            if (exemption === "none") {
                push(i + 1, "has-text", code);
            } else if (exemption === "empty") {
                push(i + 1, "empty-exemption-reason", code);
            }
        }

        // 4. Hardcoded Chinese [aria-label=...] selectors
        if (/\[aria-label\s*[*^$|~]?=\s*["']/.test(code) && CJK_RE.test(code)) {
            const exemption = checkExemption(lines, i, i);
            if (exemption === "none") {
                push(i + 1, "aria-label-selector", code);
            } else if (exemption === "empty") {
                push(i + 1, "empty-exemption-reason", code);
            }
        }
    }

    return violations;
}

export async function findE2eCopyViolations(
    root = "web/e2e",
): Promise<CopyViolation[]> {
    const violations: CopyViolation[] = [];
    for (const filePath of await walkTsFiles(root)) {
        const rel = normalizePath(filePath);
        if (shouldSkipPath(rel, root)) continue;
        const source = await readFile(filePath, "utf8");
        violations.push(...scanE2eCopySource(rel, source));
    }
    return violations.sort((a, b) =>
        a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file)
    );
}

export function formatE2eCopyViolations(violations: readonly CopyViolation[]): string {
    const lines = [
        `E2E copy-decoupling guard found ${violations.length} violation(s):`,
        ...violations.map(
            (v) => `  ${v.file}:${v.line} [${v.kind}] ${v.snippet}`,
        ),
        "",
        "Prefer stable semantic data-* hooks, href, or button[type='submit'].",
        "For dynamic test fixture entities or explicit a11y name contracts, add:",
        "  // e2e-copy-ok: <non-empty reason>",
        "See docs/design/UI_CHECKLIST.md for conventions.",
    ];
    return lines.join("\n");
}

export async function checkE2eCopyDecoupling(root = "web/e2e"): Promise<void> {
    const violations = await findE2eCopyViolations(root);
    if (violations.length > 0) {
        throw new Error(formatE2eCopyViolations(violations));
    }
}
