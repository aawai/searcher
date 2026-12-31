/**
 * Searcher UI Guard - Lightweight Hygiene Checks
 *
 * Enforces 5 bug-prevention & mobile-density hygiene rules:
 * - undefined-css-token: Prevents referencing undefined CSS custom properties (CSS files, TSX style/className, and Tailwind arbitrary var()).
 * - native-destructive-confirm: Prevents calling native confirm() / alert() / prompt() in UI code.
 * - native-form-control: Prevents raw <input type="checkbox|radio|range"> outside UI primitives/markdown.
 * - touch-hit-visual-bloat: Prevents using --touch-hit-size (or legacy --control-touch-target) directly for box-model sizing outside allowlist files.
 * - touch-font-on-non-input: Prevents applying --font-input-touch-size to non-text-input controls such as SelectTrigger or buttons.
 */

import { parseSync } from "rolldown/utils";

import { readdir, readFile } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";

async function walkFiles(
    dir: string,
    exts: readonly string[],
    skip: readonly RegExp[] = [],
): Promise<string[]> {
    const results: string[] = [];
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch {
        return results;
    }
    for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (skip.some((re) => re.test(fullPath))) continue;
        if (entry.isDirectory()) {
            results.push(...await walkFiles(fullPath, exts, skip));
        } else if (entry.isFile() && exts.includes(extname(entry.name))) {
            results.push(fullPath);
        }
    }
    return results;
}

export type OwnershipRuleId =
    | "undefined-css-token"
    | "native-destructive-confirm"
    | "native-form-control"
    | "touch-hit-visual-bloat"
    | "touch-font-on-non-input"
    | "accent-on-neutral-surface"
    | "accent-raw-mix"
    | "semantic-accent-mismatch";

export interface OwnershipViolation {
    rule: OwnershipRuleId;
    file: string;
    line: number;
    column: number;
    message: string;
    snippet: string;
}

export interface OwnershipCheckResult {
    passed: boolean;
    violations: OwnershipViolation[];
    byRule: Record<OwnershipRuleId, OwnershipViolation[]>;
    totalFilesScanned: number;
}

/**
 * Runtime CSS variables dynamically injected by JS/libraries at runtime.
 */
export const RUNTIME_CSS_VARIABLE_REGISTRY: Record<string, string> = {
    "--chrome-edge-bg":
        "syncThemeColor runtime owner: Wallpaper top-edge hex synced onto <html> for CSS-sampling mobile browsers and overscroll backdrops",
    "--wallpaper-image":
        "WallpaperSurface runtime owner: Validated source URL or CSS gradient",
    "--wallpaper-position":
        "WallpaperSurface runtime owner: Normalized focal point",
    "--masthead-dock-shift":
        "ZenLayout runtime owner: measured vertical distance from the search box's anchor to its dock above the open narrow masthead sheet",
    "--masthead-edge-gap":
        "HomeMasthead runtime owner: measured outer distance from the inset side column to the viewport edge so the ambient cushion joins flush with the screen edge",
    "--page-width":
        "DocumentPagination layout owner: physical paper metrics and measured vertical page flow",
    "--page-height":
        "DocumentPagination layout owner: physical paper metrics and measured vertical page flow",
    "--page-content-width":
        "DocumentPagination layout owner: physical paper metrics and measured vertical page flow",
    "--page-content-height":
        "DocumentPagination layout owner: physical paper metrics and measured vertical page flow",
    "--page-margin-top":
        "DocumentPagination layout owner: physical paper margins",
    "--page-margin-right":
        "DocumentPagination layout owner: physical paper margins",
    "--page-margin-bottom":
        "DocumentPagination layout owner: physical paper margins",
    "--page-margin-left":
        "DocumentPagination layout owner: physical paper margins",
    "--page-gap": "DocumentPagination layout owner: measured semantic page gap",
    "--page-pitch":
        "DocumentPagination layout owner: physical paper height plus measured semantic gap",
    "--transform-origin":
        "ui-sdk popup runtime owner: anchor-relative transform origin for menu open/close transitions",
    "--available-height":
        "ui-sdk floating runtime owner: viewport space available to the anchored popup",
    "--available-width":
        "ui-sdk floating runtime owner: horizontal space inside collision padding on the placed popup",
    "--anchor-height":
        "ui-sdk floating runtime owner: measured anchor height used to fit a popup inside its host",
    "--anchor-width":
        "ui-sdk select/popover runtime owner: trigger width matched by the anchored popup",
};

function stripCssComments(cssText: string): string {
    return cssText.replace(/\/\*[\s\S]*?\*\//g, (match) => {
        return match.replace(/[^\n]/g, " ");
    });
}

interface AstNode {
    type: string;
    start: number;
    end: number;
    [key: string]: unknown;
}

function isAstNode(value: unknown): value is AstNode {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as AstNode).type === "string" &&
        typeof (value as AstNode).start === "number" &&
        typeof (value as AstNode).end === "number"
    );
}

function parseSource(file: string, content: string): AstNode {
    return parseSync(file, content).program as unknown as AstNode;
}

function walkAst(node: AstNode, visitor: (node: AstNode) => void): void {
    visitor(node);
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
            for (const item of value) {
                if (isAstNode(item)) walkAst(item, visitor);
            }
        } else if (isAstNode(value)) {
            walkAst(value, visitor);
        }
    }
}

function walkChildren(node: AstNode, visitor: (child: AstNode) => void): void {
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) {
            for (const item of value) {
                if (isAstNode(item)) visitor(item);
            }
        } else if (isAstNode(value)) {
            visitor(value);
        }
    }
}

function getStaticStringValue(node: unknown): string | null {
    if (!isAstNode(node)) return null;
    if (node.type === "Literal" && typeof node.value === "string") {
        return node.value;
    }
    if (
        node.type === "TemplateLiteral" &&
        Array.isArray(node.expressions) &&
        node.expressions.length === 0 &&
        Array.isArray(node.quasis) &&
        node.quasis.length === 1 &&
        isAstNode(node.quasis[0])
    ) {
        const val = node.quasis[0].value as {
            cooked?: string | null;
            raw?: string;
        } | undefined;
        return val?.cooked ?? val?.raw ?? null;
    }
    return null;
}

function getTemplateElementText(node: AstNode): string | null {
    if (node.type !== "TemplateElement") return null;
    const val = node.value as {
        cooked?: string | null;
        raw?: string;
    } | undefined;
    return val?.cooked ?? val?.raw ?? null;
}

function getJsxAttrName(node: AstNode): string | null {
    if (node.type !== "JSXAttribute" || !isAstNode(node.name)) return null;
    if (node.name.type === "JSXIdentifier" && typeof node.name.name === "string") {
        return node.name.name;
    }
    return null;
}

function isTestFile(file: string): boolean {
    const norm = file.replaceAll("\\", "/");
    return /\.(test|spec)\.tsx?$/.test(norm) || norm.includes("/__tests__/");
}

/**
 * Rule: undefined-css-token
 *
 * Scans CSS files and TSX style attributes for var(--xxx) usages:
 * Every referenced CSS token must resolve to:
 * 1. Global token set defined in design-system/tokens.css
 * 2. Local scope / file definition
 * 3. Runtime-token registry (RUNTIME_CSS_VARIABLE_REGISTRY)
 */
export function checkRuleC_UndefinedCssTokens(
    cssFiles: { file: string; content: string }[],
    tokensCssContent: string,
    tsxFiles: { file: string; content: string }[] = [],
): OwnershipViolation[] {
    const violations: OwnershipViolation[] = [];

    const globalTokens = new Set<string>();
    const cleanTokensCss = stripCssComments(tokensCssContent);
    const globalTokenMatches = cleanTokensCss.matchAll(
        /--([a-zA-Z0-9_-]+)\s*:/g,
    );
    for (const match of globalTokenMatches) {
        globalTokens.add(`--${match[1]}`);
    }

    const allCssTokens = new Set<string>(globalTokens);

    for (const { file, content } of cssFiles) {
        const normPath = file.replaceAll("\\", "/");
        const cleanContent = stripCssComments(content);

        const localTokens = new Set<string>();
        const localMatches = cleanContent.matchAll(/--([a-zA-Z0-9_-]+)\s*:/g);
        for (const match of localMatches) {
            const name = `--${match[1]}`;
            localTokens.add(name);
            allCssTokens.add(name);
        }

        const varRegex = /var\(\s*--([a-zA-Z0-9_-]+)/g;
        let varMatch: RegExpExecArray | null;
        while ((varMatch = varRegex.exec(cleanContent)) !== null) {
            const varName = `--${varMatch[1]}`;

            if (
                !globalTokens.has(varName) &&
                !localTokens.has(varName) &&
                !RUNTIME_CSS_VARIABLE_REGISTRY[varName]
            ) {
                const preLines = cleanContent.slice(0, varMatch.index).split(
                    "\n",
                );
                const line = preLines.length;
                const column = preLines[preLines.length - 1].length + 1;

                violations.push({
                    rule: "undefined-css-token",
                    file: normPath,
                    line,
                    column,
                    message:
                        `CSS variable '${varName}' is referenced but not defined in tokens.css, local scope, or runtime-token registry.`,
                    snippet: `var(${varName})`,
                });
            }
        }
    }

    for (const { file, content } of tsxFiles) {
        const normPath = file.replaceAll("\\", "/");
        const source = parseSource(file, content);
        const checkVarMatches = (
            text: string,
            lit: AstNode,
            contextLabel: string,
        ) => {
            const varRegex = /var\(\s*--([a-zA-Z0-9_-]+)/g;
            let varMatch: RegExpExecArray | null;
            while ((varMatch = varRegex.exec(text)) !== null) {
                const varName = `--${varMatch[1]}`;
                if (
                    !allCssTokens.has(varName) &&
                    !RUNTIME_CSS_VARIABLE_REGISTRY[varName]
                ) {
                    const { line, column } = indexToLineCol(content, lit.start);
                    violations.push({
                        rule: "undefined-css-token",
                        file: normPath,
                        line,
                        column,
                        message:
                            `CSS variable '${varName}' in ${contextLabel} is not defined in tokens.css, CSS scope, or runtime-token registry.`,
                        snippet: `var(${varName})`,
                    });
                }
            }
        };

        const visitTsx = (
            node: AstNode,
            attrContext: "style" | "className" | null,
        ): void => {
            if (node.type === "JSXAttribute" && isAstNode(node.value)) {
                const attrName = getJsxAttrName(node);
                if (attrName === "style" || attrName === "className") {
                    visitTsx(node.value, attrName);
                    return;
                }
            }

            const litText = node.type === "Literal" &&
                    typeof node.value === "string"
                ? node.value
                : getTemplateElementText(node);
            if (litText !== null) {
                if (attrContext === "style") {
                    checkVarMatches(litText, node, "TSX style");
                } else if (attrContext === "className") {
                    checkVarMatches(litText, node, "TSX className");
                } else {
                    const arbitraryRegex = /\[[^\]]+\]/g;
                    let arbMatch: RegExpExecArray | null;
                    while ((arbMatch = arbitraryRegex.exec(litText)) !== null) {
                        checkVarMatches(
                            arbMatch[0],
                            node,
                            "TSX Tailwind arbitrary class",
                        );
                    }
                }
                return;
            }

            walkChildren(node, (child) => visitTsx(child, attrContext));
        };

        visitTsx(source, null);
    }

    return violations;
}

const NATIVE_DIALOG_FUNCTIONS = new Set(["confirm", "alert", "prompt"]);

/**
 * Rule: native-destructive-confirm
 *
 * Native confirm(...) / alert(...) / prompt(...) (including window.* / globalThis.*)
 * is forbidden in UI code; use accessible AlertDialog / Dialog instead.
 */
export function checkRuleD_NativeConfirm(
    file: string,
    content: string,
): OwnershipViolation[] {
    if (isTestFile(file) || !/\.tsx?$/.test(file)) return [];
    const source = parseSource(file, content);
    const violations: OwnershipViolation[] = [];
    walkAst(source, (node) => {
        if (node.type !== "CallExpression" || !isAstNode(node.callee)) return;
        const callee = node.callee;
        let name: string | undefined;
        let dialogFn: string | undefined;
        if (
            callee.type === "Identifier" &&
            typeof callee.name === "string" &&
            NATIVE_DIALOG_FUNCTIONS.has(callee.name)
        ) {
            name = callee.name;
            dialogFn = callee.name;
        }
        if (callee.type === "MemberExpression" && isAstNode(callee.object)) {
            const target = callee.object;
            const property = callee.computed === true
                ? getStaticStringValue(callee.property) ?? undefined
                : isAstNode(callee.property) &&
                        callee.property.type === "Identifier" &&
                        typeof callee.property.name === "string"
                ? callee.property.name
                : undefined;
            if (
                target.type === "Identifier" &&
                typeof target.name === "string" &&
                ["window", "globalThis"].includes(target.name) &&
                property &&
                NATIVE_DIALOG_FUNCTIONS.has(property)
            ) {
                name = `${target.name}.${property}`;
                dialogFn = property;
            }
        }
        if (!name || !dialogFn) return;
        const { line, column } = indexToLineCol(content, node.start);
        violations.push({
            rule: "native-destructive-confirm",
            file: file.replaceAll("\\", "/"),
            line,
            column,
            message:
                `Native ${dialogFn}() is forbidden; use the canonical AlertDialog or Dialog.`,
            snippet: name + "(...)",
        });
    });
    return violations;
}

/** Choice controls come from components/ui (Checkbox, RadioGroup, Switch, Slider), never a native input. */
const NATIVE_CHOICE_TYPES: Record<string, true> = {
    checkbox: true,
    radio: true,
    range: true,
};

/** Primitives own their markup; rendered Markdown task lists are document content, not UI controls. */
function isNativeFormControlOwner(file: string): boolean {
    const path = file.replaceAll("\\", "/");
    return path.includes("/components/ui/") ||
        path.endsWith("/components/searcher/NoteMarkdown.tsx");
}

/**
 * Rule: native-form-control
 *
 * Prevents raw <input type="checkbox|radio|range"> outside components/ui/ and NoteMarkdown.tsx.
 */
export function checkNativeFormControl(
    file: string,
    content: string,
): OwnershipViolation[] {
    if (isTestFile(file) || !file.endsWith(".tsx")) return [];
    if (isNativeFormControlOwner(file)) return [];

    const source = parseSource(file, content);
    const violations: OwnershipViolation[] = [];

    walkAst(source, (node) => {
        if (node.type !== "JSXOpeningElement") return;
        if (
            !isAstNode(node.name) ||
            node.name.type !== "JSXIdentifier" ||
            node.name.name !== "input"
        ) {
            return;
        }
        const attrs = Array.isArray(node.attributes) ? node.attributes : [];
        for (const attr of attrs) {
            if (!isAstNode(attr) || getJsxAttrName(attr) !== "type") continue;
            const inputType = isAstNode(attr.value) &&
                    attr.value.type === "Literal" &&
                    typeof attr.value.value === "string"
                ? attr.value.value
                : null;
            if (inputType && Object.hasOwn(NATIVE_CHOICE_TYPES, inputType)) {
                const { line, column } = indexToLineCol(content, attr.start);
                violations.push({
                    rule: "native-form-control",
                    file: file.replaceAll("\\", "/"),
                    line,
                    column,
                    message:
                        `Native <input type="${inputType}"> is forbidden; use components/ui primitives.`,
                    snippet: `<input type="${inputType}" />`,
                });
            }
        }
    });

    return violations;
}

const TOUCH_HIT_WHITELIST = new Set([
    "web/src/features/dock/WorkspaceDock.tsx",
    "web/src/components/searcher/pane-resize-handle.css",
    "web/src/components/searcher/launcher.css",
]);

function isTouchHitWhitelisted(file: string): boolean {
    const norm = file.replaceAll("\\", "/");
    for (const allowed of TOUCH_HIT_WHITELIST) {
        if (norm === allowed || norm.endsWith(`/${allowed}`)) return true;
    }
    return false;
}

/**
 * Rule: touch-hit-visual-bloat
 *
 * Forbids applying --touch-hit-size (or legacy --control-touch-target) directly
 * to box-model sizing properties (height, min-height, width, min-width, padding*, flex-basis)
 * outside explicit large-touch-surface allowlist files.
 */
export function checkTouchHitVisualBloat(
    cssFiles: { file: string; content: string }[],
    tsxFiles: { file: string; content: string }[] = [],
): OwnershipViolation[] {
    const violations: OwnershipViolation[] = [];
    const cssDeclRegex =
        /(?:^|[;{\s])(min-height|height|min-width|width|padding(?:-[a-z-]+)?|flex-basis)\s*:\s*([^;{}]*var\(\s*--(?:touch-hit-size|control-touch-target)\b[^;{}]*)/gi;
    const twClassRegex =
        /\b(?:min-h|h|min-w|w|p|px|py|pt|pb|pl|pr|ps|pe|basis)-\[[^\]]*var\(\s*--(?:touch-hit-size|control-touch-target)\b[^\]]*\]/g;
    const inlineStyleRegex =
        /(?:minHeight|height|minWidth|width|padding[A-Za-z]*|flexBasis)\s*:\s*["'`][^"'`]*var\(\s*--(?:touch-hit-size|control-touch-target)\b[^"'`]*["'`]/g;

    for (const { file, content } of cssFiles) {
        const normPath = file.replaceAll("\\", "/");
        if (isTouchHitWhitelisted(normPath)) continue;
        const clean = stripCssComments(content);
        let match: RegExpExecArray | null;
        cssDeclRegex.lastIndex = 0;
        while ((match = cssDeclRegex.exec(clean)) !== null) {
            const matchOffset = match.index +
                match[0].indexOf(match[1]);
            const preLines = clean.slice(0, matchOffset).split("\n");
            const line = preLines.length;
            const column = preLines[preLines.length - 1].length + 1;
            violations.push({
                rule: "touch-hit-visual-bloat",
                file: normPath,
                line,
                column,
                message:
                    "Do not use --touch-hit-size for visual box-model sizing; use --control-height / --control-compact-height / --row-min-height, and assign --touch-hit-size only to --touch-target-size (::after hit area).",
                snippet: `${match[1]}: ${match[2].trim()}`,
            });
        }
    }

    for (const { file, content } of tsxFiles) {
        const normPath = file.replaceAll("\\", "/");
        if (isTouchHitWhitelisted(normPath) || isTestFile(normPath)) continue;
        const source = parseSource(file, content);
        const visitTsx = (
            node: AstNode,
            attrContext: "style" | "className" | null,
        ): void => {
            if (node.type === "JSXAttribute" && isAstNode(node.value)) {
                const attrName = getJsxAttrName(node);
                if (attrName === "className" || attrName === "style") {
                    visitTsx(node.value, attrName);
                    return;
                }
            }

            const litText = node.type === "Literal" &&
                    typeof node.value === "string"
                ? node.value
                : getTemplateElementText(node);
            if (litText !== null) {
                if (attrContext === "style") {
                    let match: RegExpExecArray | null;
                    inlineStyleRegex.lastIndex = 0;
                    while ((match = inlineStyleRegex.exec(litText)) !== null) {
                        const { line, column } = indexToLineCol(
                            content,
                            node.start + match.index,
                        );
                        violations.push({
                            rule: "touch-hit-visual-bloat",
                            file: normPath,
                            line,
                            column,
                            message:
                                "Do not use --touch-hit-size in inline style sizing; use --control-height / --control-compact-height / --row-min-height.",
                            snippet: match[0],
                        });
                    }
                    return;
                }
                let match: RegExpExecArray | null;
                twClassRegex.lastIndex = 0;
                while ((match = twClassRegex.exec(litText)) !== null) {
                    const { line, column } = indexToLineCol(
                        content,
                        node.start + match.index,
                    );
                    violations.push({
                        rule: "touch-hit-visual-bloat",
                        file: normPath,
                        line,
                        column,
                        message:
                            "Do not use --touch-hit-size in box-model Tailwind utilities; use --control-height / --control-compact-height / --row-min-height.",
                        snippet: match[0],
                    });
                }
                return;
            }

            if (
                attrContext === "style" &&
                node.type === "Property" &&
                getStaticStringValue(node.value) !== null
            ) {
                const pairText = content.slice(node.start, node.end);
                let match: RegExpExecArray | null;
                inlineStyleRegex.lastIndex = 0;
                while ((match = inlineStyleRegex.exec(pairText)) !== null) {
                    const { line, column } = indexToLineCol(
                        content,
                        node.start + match.index,
                    );
                    violations.push({
                        rule: "touch-hit-visual-bloat",
                        file: normPath,
                        line,
                        column,
                        message:
                            "Do not use --touch-hit-size in inline style sizing; use --control-height / --control-compact-height / --row-min-height.",
                        snippet: match[0],
                    });
                }
                return;
            }

            walkChildren(node, (child) => visitTsx(child, attrContext));
        };
        visitTsx(source, null);
    }

    return violations;
}

const NON_INPUT_SELECTOR_PATTERN =
    /\[data-slot=["']select-trigger["']\]|\.select-trigger\b|\[role=["']button["']\]|(^|[\s,:>(])\.?button\b/;

/**
 * Rule: touch-font-on-non-input
 *
 * Prevents applying --font-input-touch-size (16px iOS focus-zoom guard) to
 * non-text-input controls such as SelectTrigger or buttons.
 */
export function checkTouchFontOnNonInput(
    cssFiles: { file: string; content: string }[],
): OwnershipViolation[] {
    const violations: OwnershipViolation[] = [];
    for (const { file, content } of cssFiles) {
        const normPath = file.replaceAll("\\", "/");
        const clean = stripCssComments(content);
        const selectorStack: string[] = [];
        let buffer = "";
        let i = 0;
        let line = 1;
        let col = 1;

        const checkDecl = (raw: string) => {
            const decl = raw.trim();
            if (
                decl.includes("var(--font-input-touch-size)") &&
                selectorStack.some((sel) =>
                    !sel.startsWith("@") &&
                    NON_INPUT_SELECTOR_PATTERN.test(sel)
                )
            ) {
                violations.push({
                    rule: "touch-font-on-non-input",
                    file: normPath,
                    line,
                    column: Math.max(1, col - decl.length),
                    message:
                        "Do not apply --font-input-touch-size to non-text-input controls (e.g. SelectTrigger or buttons); only native text inputs zoom on iOS focus.",
                    snippet: decl,
                });
            }
        };

        while (i < clean.length) {
            const ch = clean[i];
            if (ch === "{") {
                selectorStack.push(buffer.trim());
                buffer = "";
            } else if (ch === "}") {
                checkDecl(buffer);
                selectorStack.pop();
                buffer = "";
            } else if (ch === ";") {
                checkDecl(buffer);
                buffer = "";
            } else {
                buffer += ch;
            }
            if (ch === "\n") {
                line++;
                col = 1;
            } else {
                col++;
            }
            i++;
        }
    }
    return violations;
}

const GLOBAL_NEUTRAL_SURFACE_TOKENS = new Set([
    "--surface-code-well",
    "--surface-chip",
    "--window-shell-solid-bg",
    "--window-shell-glass-base",
    "--window-shell-inactive-glass-base",
    "--material-dark-base",
    "--wallpaper-shade-base",
    "--wallpaper-canvas-ambient",
]);

const STANDARD_NEUTRAL_SURFACE_TOKENS = new Set([
    "--surface-user-note",
    "--window-sidebar-active-bg",
    "--dock-active-bg",
]);

const DESIGN_SYSTEM_THEME_FILE_RE =
    /(?:^|\/)design-system\/themes\/[^/]+\.css$/;

function isDesignSystemTokenFile(file: string): boolean {
    const norm = file.replaceAll("\\", "/");
    return norm === "tokens.css" ||
        norm.endsWith("design-system/tokens.css") ||
        DESIGN_SYSTEM_THEME_FILE_RE.test(norm);
}

const ACCENT_RAW_MIX_ALLOWLIST = [
    "design-system/tokens.css",
    "features/home-masthead/home-masthead.css",
];

function stripCssNotFunctional(selector: string): string {
    let result = "";
    let i = 0;
    while (i < selector.length) {
        if (selector.slice(i, i + 5).toLowerCase() === ":not(") {
            let depth = 1;
            i += 5;
            while (i < selector.length && depth > 0) {
                if (selector[i] === "(") depth++;
                else if (selector[i] === ")") depth--;
                i++;
            }
        } else {
            result += selector[i];
            i++;
        }
    }
    return result;
}

function stackHasAttribute(
    selectorStack: string[],
    pattern: RegExp,
): boolean {
    return selectorStack.some((raw) =>
        pattern.test(stripCssNotFunctional(raw))
    );
}

function indexToLineCol(
    text: string,
    index: number,
): { line: number; column: number } {
    let line = 1;
    let column = 1;
    for (let i = 0; i < index; i++) {
        if (text[i] === "\n") {
            line++;
            column = 1;
        } else {
            column++;
        }
    }
    return { line, column };
}

/**
 * Rule: accent-on-neutral-surface
 *
 * Prevents mixing --accent into locked neutral surfaces in tokens.css and design-system/themes/*.css.
 */
export function checkAccentOnNeutralSurface(
    cssFiles: { file: string; content: string }[],
): OwnershipViolation[] {
    const violations: OwnershipViolation[] = [];
    const accentRefRe = /var\(\s*--accent(?:-[a-zA-Z0-9_-]+)?\s*(?:,|\))/;
    const contrastMoreRe = /\[\s*data-contrast\s*=\s*["']more["']\s*\]/;
    const accentFillStyleRe =
        /\[\s*data-visual-style\s*=\s*["'](?:vivid|retro|pebble)["']\s*\]/;

    for (const { file, content } of cssFiles) {
        if (!isDesignSystemTokenFile(file)) {
            continue;
        }
        const clean = stripCssComments(content);
        const selectorStack: string[] = [];
        let buffer = "";
        let line = 1;
        let col = 1;

        const checkDecl = (raw: string, endLine: number, endCol: number) => {
            const decl = raw.trim();
            if (!decl) return;
            const colon = decl.indexOf(":");
            if (colon <= 0) return;
            const prop = decl.slice(0, colon).trim();
            const val = decl.slice(colon + 1).trim();
            if (!accentRefRe.test(val)) return;

            const isHighContrast = stackHasAttribute(
                selectorStack,
                contrastMoreRe,
            );
            const allowsAccentFill = stackHasAttribute(
                selectorStack,
                accentFillStyleRe,
            );

            if (GLOBAL_NEUTRAL_SURFACE_TOKENS.has(prop) && !isHighContrast) {
                violations.push({
                    rule: "accent-on-neutral-surface",
                    file,
                    line: endLine,
                    column: Math.max(1, endCol - decl.length),
                    message:
                        `Neutral surface token ${prop} must not reference --accent outside [data-contrast="more"].`,
                    snippet: decl.replace(/\s+/g, " ").slice(0, 120),
                });
            } else if (
                STANDARD_NEUTRAL_SURFACE_TOKENS.has(prop) &&
                !isHighContrast &&
                !allowsAccentFill
            ) {
                violations.push({
                    rule: "accent-on-neutral-surface",
                    file,
                    line: endLine,
                    column: Math.max(1, endCol - decl.length),
                    message:
                        `Standard surface token ${prop} must not reference --accent outside [data-visual-style="vivid"], [data-visual-style="retro"], or [data-contrast="more"].`,
                    snippet: decl.replace(/\s+/g, " ").slice(0, 120),
                });
            }
        };

        let quote: "'" | '"' | null = null;
        for (let i = 0; i < clean.length; i++) {
            const ch = clean[i];
            if (quote !== null) {
                buffer += ch;
                if (ch === "\\" && i + 1 < clean.length) {
                    const next = clean[++i];
                    buffer += next;
                    if (next === "\n") {
                        line++;
                        col = 1;
                    } else {
                        col += 2;
                    }
                    continue;
                }
                if (ch === quote) quote = null;
            } else if (ch === "'" || ch === '"') {
                quote = ch;
                buffer += ch;
            } else if (ch === "{") {
                selectorStack.push(buffer.trim());
                buffer = "";
            } else if (ch === "}") {
                checkDecl(buffer, line, col);
                selectorStack.pop();
                buffer = "";
            } else if (ch === ";") {
                checkDecl(buffer, line, col);
                buffer = "";
            } else {
                buffer += ch;
            }
            if (ch === "\n") {
                line++;
                col = 1;
            } else {
                col++;
            }
        }
    }
    return violations;
}

/**
 * Rule: accent-raw-mix
 *
 * Prevents raw color-mix(...) expressions referencing --accent or --ring
 * outside tokens.css and home-masthead.css (skipping design-lab/).
 */
export function checkAccentRawMix(
    cssFiles: { file: string; content: string }[],
): OwnershipViolation[] {
    const violations: OwnershipViolation[] = [];
    const mixStartRe = /color-mix\s*\(/gi;
    const accentOrRingRe =
        /var\(\s*--(?:accent|ring)(?:-[a-zA-Z0-9_-]+)?\s*(?:,|\))/;

    for (const { file, content } of cssFiles) {
        const norm = file.replaceAll("\\", "/");
        if (norm.includes("/design-lab/")) continue;
        if (
            isDesignSystemTokenFile(norm) ||
            ACCENT_RAW_MIX_ALLOWLIST.some((suffix) => norm.endsWith(suffix))
        ) {
            continue;
        }
        const clean = stripCssComments(content);
        mixStartRe.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = mixStartRe.exec(clean)) !== null) {
            const start = match.index;
            const openParen = start + match[0].length - 1;
            let depth = 1;
            let cursor = openParen + 1;
            while (cursor < clean.length && depth > 0) {
                if (clean[cursor] === "(") depth++;
                else if (clean[cursor] === ")") depth--;
                cursor++;
            }
            const expr = clean.slice(start, cursor);
            if (accentOrRingRe.test(expr)) {
                const { line, column } = indexToLineCol(clean, start);
                violations.push({
                    rule: "accent-raw-mix",
                    file,
                    line,
                    column,
                    message:
                        "Do not write raw color-mix() with --accent or --ring in feature CSS; consume semantic tokens from tokens.css.",
                    snippet: expr.replace(/\s+/g, " ").slice(0, 120),
                });
            }
        }
    }
    return violations;
}

/**
 * Rule: semantic-accent-mismatch
 *
 * Prevents combining --accent-soft with --success / --warning / --danger
 * within the same CSS rule block (leaf declarations only, ignoring nested child blocks).
 */
export function checkSemanticAccentMismatch(
    cssFiles: { file: string; content: string }[],
): OwnershipViolation[] {
    const violations: OwnershipViolation[] = [];
    const accentSoftRe = /var\(\s*--accent-soft\s*(?:,|\))/;
    const statusTokenRe =
        /var\(\s*--(?:success|warning|danger)(?:-[a-zA-Z0-9_-]+)?\s*(?:,|\))/;

    for (const { file, content } of cssFiles) {
        const norm = file.replaceAll("\\", "/");
        if (norm.includes("/design-lab/")) continue;
        const clean = stripCssComments(content);
        const frameStack: {
            selector: string;
            decls: string[];
            line: number;
            column: number;
        }[] = [];
        let buffer = "";
        let line = 1;
        let col = 1;

        let quote: "'" | '"' | null = null;
        for (let i = 0; i < clean.length; i++) {
            const ch = clean[i];
            if (quote !== null) {
                buffer += ch;
                if (ch === "\\" && i + 1 < clean.length) {
                    const next = clean[++i];
                    buffer += next;
                    if (next === "\n") {
                        line++;
                        col = 1;
                    } else {
                        col += 2;
                    }
                    continue;
                }
                if (ch === quote) quote = null;
            } else if (ch === "'" || ch === '"') {
                quote = ch;
                buffer += ch;
            } else if (ch === "{") {
                frameStack.push({
                    selector: buffer.trim().replace(/\s+/g, " "),
                    decls: [],
                    line,
                    column: col,
                });
                buffer = "";
            } else if (ch === ";") {
                const decl = buffer.trim();
                if (decl && frameStack.length > 0) {
                    frameStack[frameStack.length - 1].decls.push(decl);
                }
                buffer = "";
            } else if (ch === "}") {
                const decl = buffer.trim();
                if (decl && frameStack.length > 0) {
                    frameStack[frameStack.length - 1].decls.push(decl);
                }
                buffer = "";
                const frame = frameStack.pop();
                if (frame && frame.decls.length > 0) {
                    const joined = frame.decls.join("; ");
                    if (
                        accentSoftRe.test(joined) && statusTokenRe.test(joined)
                    ) {
                        violations.push({
                            rule: "semantic-accent-mismatch",
                            file,
                            line: frame.line,
                            column: frame.column,
                            message:
                                `Do not mix --accent-soft with semantic status tokens (--success/--warning/--danger) in the same rule (${frame.selector}).`,
                            snippet: joined.replace(/\s+/g, " ").slice(0, 120),
                        });
                    }
                }
            } else {
                buffer += ch;
            }
            if (ch === "\n") {
                line++;
                col = 1;
            } else {
                col++;
            }
        }
    }
    return violations;
}

export async function scanOwnership(
    targetDir: string,
    baseDir = targetDir,
): Promise<OwnershipCheckResult> {
    const violations: OwnershipViolation[] = [];
    const cssFiles: { file: string; content: string }[] = [];
    const tsxFiles: { file: string; content: string }[] = [];
    let tokensCssContent = "";
    let totalFilesScanned = 0;

    // Try loading tokens.css from known locations relative to baseDir or targetDir
    for (
        const candidate of [
            join(baseDir, "web/src/design-system/tokens.css"),
            join(targetDir, "design-system/tokens.css"),
            join(targetDir, "tokens.css"),
        ]
    ) {
        try {
            tokensCssContent = await readFile(candidate, "utf8");
            if (tokensCssContent.length > 0) {
                const themesDir = join(dirname(candidate), "themes");
                const themeFiles: string[] = [];
                try {
                    for (
                        const themeEntry of await readdir(themesDir, {
                            withFileTypes: true,
                        })
                    ) {
                        if (
                            themeEntry.isFile() &&
                            themeEntry.name.endsWith(".css")
                        ) {
                            themeFiles.push(themeEntry.name);
                        }
                    }
                    themeFiles.sort();
                    for (const name of themeFiles) {
                        tokensCssContent += "\n" +
                            await readFile(join(themesDir, name), "utf8");
                    }
                } catch {
                    // No sibling themes directory.
                }
                break;
            }
        } catch {
            // Ignore missing candidate
        }
    }

    const scannedPaths = await walkFiles(
        targetDir,
        [".css", ".tsx", ".ts"],
        [
            /\/node_modules\//,
            /\/\.git\//,
            /\/dist\//,
            /\/\.vite\//,
            /\/\.llm-wiki\//,
        ],
    );
    for (const filePath of scannedPaths) {
        if (isTestFile(filePath)) continue;

        totalFilesScanned++;
        const relPath = relative(baseDir, filePath).replaceAll("\\", "/");
        const content = await readFile(filePath, "utf8");
        const normPath = filePath.replaceAll("\\", "/");

        if (normPath.endsWith(".css")) {
            cssFiles.push({ file: relPath, content });
        } else if (normPath.endsWith(".tsx")) {
            tsxFiles.push({ file: relPath, content });
            violations.push(...checkRuleD_NativeConfirm(relPath, content));
            violations.push(...checkNativeFormControl(relPath, content));
        } else if (normPath.endsWith(".ts")) {
            violations.push(...checkRuleD_NativeConfirm(relPath, content));
        }
    }

    if (tokensCssContent.length > 0 || cssFiles.length > 0) {
        violations.push(
            ...checkRuleC_UndefinedCssTokens(
                cssFiles,
                tokensCssContent,
                tsxFiles,
            ),
        );
    }

    violations.push(...checkTouchHitVisualBloat(cssFiles, tsxFiles));
    violations.push(...checkTouchFontOnNonInput(cssFiles));
    violations.push(...checkAccentOnNeutralSurface(cssFiles));
    violations.push(...checkAccentRawMix(cssFiles));
    violations.push(...checkSemanticAccentMismatch(cssFiles));

    violations.sort((a, b) => {
        const fileCmp = a.file.localeCompare(b.file);
        if (fileCmp !== 0) return fileCmp;
        if (a.line !== b.line) return a.line - b.line;
        return a.column - b.column;
    });

    const byRule: Record<OwnershipRuleId, OwnershipViolation[]> = {
        "undefined-css-token": [],
        "native-destructive-confirm": [],
        "native-form-control": [],
        "touch-hit-visual-bloat": [],
        "touch-font-on-non-input": [],
        "accent-on-neutral-surface": [],
        "accent-raw-mix": [],
        "semantic-accent-mismatch": [],
    };

    for (const v of violations) {
        byRule[v.rule].push(v);
    }

    return {
        passed: violations.length === 0,
        violations,
        byRule,
        totalFilesScanned,
    };
}

export function formatOwnershipReport(result: OwnershipCheckResult): string {
    const lines: string[] = [];
    lines.push("============================================================");
    lines.push("Searcher UI Guard - Hygiene Verification");
    lines.push("============================================================");
    lines.push(`Total scanned files: ${result.totalFilesScanned}`);
    lines.push(`Total violations:    ${result.violations.length}`);
    lines.push(
        `  undefined-css-token:        ${
            result.byRule["undefined-css-token"].length
        }`,
    );
    lines.push(
        `  native-destructive-confirm: ${
            result.byRule["native-destructive-confirm"].length
        }`,
    );
    lines.push(
        `  native-form-control:        ${
            result.byRule["native-form-control"].length
        }`,
    );
    lines.push(
        `  touch-hit-visual-bloat:     ${
            result.byRule["touch-hit-visual-bloat"].length
        }`,
    );
    lines.push(
        `  touch-font-on-non-input:    ${
            result.byRule["touch-font-on-non-input"].length
        }`,
    );
    lines.push(
        `  accent-on-neutral-surface:  ${
            result.byRule["accent-on-neutral-surface"].length
        }`,
    );
    lines.push(
        `  accent-raw-mix:             ${
            result.byRule["accent-raw-mix"].length
        }`,
    );
    lines.push(
        `  semantic-accent-mismatch:   ${
            result.byRule["semantic-accent-mismatch"].length
        }`,
    );
    lines.push("------------------------------------------------------------");

    if (result.violations.length > 0) {
        lines.push("\n[FAIL] UI HYGIENE VIOLATIONS DETECTED:\n");
        for (const v of result.violations) {
            lines.push(`  [${v.rule}] ${v.file}:${v.line}:${v.column}`);
            lines.push(`    ${v.message}`);
            lines.push(`    Snippet: ${v.snippet}\n`);
        }
        lines.push(
            "============================================================",
        );
    } else {
        lines.push("\n[PASS] All UI hygiene checks passed.");
        lines.push(
            "============================================================",
        );
    }

    return lines.join("\n");
}

if (import.meta.main) {
    const args = process.argv.slice(2);
    const targetDir = args[0] ?? "web/src";
    const baseDir = args[1] ?? process.cwd();
    const result = await scanOwnership(targetDir, baseDir);
    console.log(formatOwnershipReport(result));
    process.exit(result.passed ? 0 : 1);
}
