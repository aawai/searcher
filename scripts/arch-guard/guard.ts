/**
 * Searcher Architecture & Code Hygiene Guard
 *
 * Mechanically enforces repository invariants previously documented only in prose:
 * 1. no-drizzle-get: Forbids Drizzle `.get()` on query builder chains in `src/`.
 * 2. no-unsafe-in-store-run: Forbids nested `store.run()`, `fetch()`, and password hashing inside `DatabaseStore.run()` callbacks.
 * 3. no-module-mutable-let: Forbids top-level `let` declarations in non-test `src/` files.
 * 4. feature-route-registration: Every `src/features/*\/*.route.ts` must export `register*Routes` and be imported & called in `src/app.ts`.
 * 5. no-raw-c-json-in-routes: Feature route files must use `c.success()` / `c.fail()` instead of raw `c.json()`.
 * 6. no-unsanitized-markdown-or-innerhtml: Forbids `dangerouslySetInnerHTML` and requires `rehype-sanitize` whenever `react-markdown` is imported.
 * 7. no-hardcoded-matchmedia-px: Forbids numeric `px` literals inside `matchMedia(...)` outside `web/src/design-system/breakpoints.ts`.
 * 8. css-cascade-import-order: Verifies `web/src/main.tsx` imports `home-layouts.css`, `global.css`, and `launcher.css` in cascade order.
 * 9. no-frontend-import-backend-src: Forbids `web/src/` (including tests) from importing backend `src/*`, `@internal/*`, or `@logger` (only `@shared/*` is permitted).
 */

import { parseSync } from "rolldown/utils";
import { readdir, readFile } from "node:fs/promises";
import { dirname, extname, join, posix, relative } from "node:path";

const normalizePosix = posix.normalize;

async function walkFiles(
    dir: string,
    exts: readonly string[],
): Promise<string[]> {
    const results: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...await walkFiles(fullPath, exts));
        } else if (entry.isFile() && exts.includes(extname(entry.name))) {
            results.push(fullPath);
        }
    }
    return results;
}

export type ArchRuleId =
    | "no-drizzle-get"
    | "no-unsafe-in-store-run"
    | "no-module-mutable-let"
    | "feature-route-registration"
    | "no-raw-c-json-in-routes"
    | "no-unsanitized-markdown-or-innerhtml"
    | "no-hardcoded-matchmedia-px"
    | "css-cascade-import-order"
    | "no-frontend-import-backend-src";

export interface ArchViolation {
    rule: ArchRuleId;
    file: string;
    line: number;
    column: number;
    message: string;
    snippet: string;
}

export interface ArchCheckResult {
    passed: boolean;
    violations: ArchViolation[];
    byRule: Record<ArchRuleId, ArchViolation[]>;
    totalFilesScanned: number;
}

const DRIZZLE_CHAIN_METHODS = new Set([
    "select",
    "selectDistinct",
    "from",
    "where",
    "limit",
    "offset",
    "insert",
    "values",
    "update",
    "set",
    "delete",
    "returning",
    "innerJoin",
    "leftJoin",
    "rightJoin",
    "fullJoin",
    "orderBy",
    "groupBy",
    "having",
    "onConflictDoNothing",
    "onConflictDoUpdate",
]);

const STORE_RECEIVER_NAMES = new Set([
    "store",
    "dbStore",
    "this",
]);

const PASSWORD_HASH_CALLEES = new Set([
    "hashPassword",
    "verifyPassword",
    "scrypt",
    "scryptSync",
    "pbkdf2",
    "pbkdf2Sync",
    "deriveBits",
    "deriveKey",
]);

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

function getStringLiteralValue(node: unknown): string | null {
    if (
        isAstNode(node) &&
        node.type === "Literal" &&
        typeof node.value === "string"
    ) {
        return node.value;
    }
    return null;
}

function getPropertyName(member: AstNode): string | null {
    if (member.computed === true) return null;
    const prop = member.property;
    if (
        isAstNode(prop) &&
        (prop.type === "Identifier" || prop.type === "PrivateIdentifier") &&
        typeof prop.name === "string"
    ) {
        return prop.name;
    }
    return null;
}

function posOf(
    content: string,
    node: AstNode,
): { line: number; column: number } {
    const offset = node.start;
    let line = 1;
    let lastNewline = -1;
    for (let i = 0; i < offset; i++) {
        if (content.charCodeAt(i) === 10) {
            line++;
            lastNewline = i;
        }
    }
    return { line, column: offset - lastNewline };
}

function snippetOf(content: string, node: AstNode, max = 80): string {
    return content.slice(node.start, node.end).slice(0, max);
}

function isTestFile(file: string): boolean {
    const norm = file.replaceAll("\\", "/");
    return /\.(test|spec)\.tsx?$/.test(norm) || norm.includes("/__tests__/") ||
        norm.includes("/testing/");
}

function unwrapReceiverText(expr: AstNode, content: string): string {
    return content.slice(expr.start, expr.end).replace(/\s+/g, "");
}

function isStoreReceiver(expr: AstNode, content: string): boolean {
    if (expr.type === "ThisExpression") return true;
    if (expr.type === "Identifier" && typeof expr.name === "string") {
        return STORE_RECEIVER_NAMES.has(expr.name);
    }
    if (expr.type === "MemberExpression") {
        const prop = expr.property;
        if (isAstNode(prop) && prop.type === "Identifier") {
            return prop.name === "store" || prop.name === "dbStore";
        }
        if (isAstNode(prop) && prop.type === "PrivateIdentifier") {
            return prop.name === "store" || prop.name === "dbStore";
        }
    }
    const text = unwrapReceiverText(expr, content);
    return text.endsWith(".store") || text.endsWith(".dbStore");
}

function isDrizzleChainRoot(expr: AstNode): boolean {
    let cur: AstNode = expr;
    let sawDrizzleMethod = false;
    while (true) {
        if (cur.type === "ChainExpression" && isAstNode(cur.expression)) {
            cur = cur.expression;
            continue;
        }
        if (
            cur.type === "CallExpression" &&
            isAstNode(cur.callee) &&
            cur.callee.type === "MemberExpression" &&
            isAstNode(cur.callee.object)
        ) {
            const methodName = getPropertyName(cur.callee);
            if (methodName && DRIZZLE_CHAIN_METHODS.has(methodName)) {
                sawDrizzleMethod = true;
            }
            cur = cur.callee.object;
            continue;
        }
        break;
    }
    if (!sawDrizzleMethod) return false;
    if (cur.type === "Identifier" && typeof cur.name === "string") {
        return cur.name === "db" || cur.name === "tx" ||
            cur.name.endsWith("Db");
    }
    if (cur.type === "MemberExpression") {
        const name = getPropertyName(cur);
        return name === "db" || name === "tx";
    }
    return false;
}

/** Rule 1: Forbid `.get()` on Drizzle query chains. */
export function checkNoDrizzleGet(
    file: string,
    content: string,
): ArchViolation[] {
    if (isTestFile(file) || !file.endsWith(".ts")) return [];
    const source = parseSource(file, content);
    const violations: ArchViolation[] = [];

    walkAst(source, (node) => {
        if (node.type !== "CallExpression" || !isAstNode(node.callee)) return;
        if (node.callee.type !== "MemberExpression") return;
        if (getPropertyName(node.callee) !== "get") return;
        if (!isAstNode(node.callee.object)) return;
        if (!isDrizzleChainRoot(node.callee.object)) return;

        const { line, column } = posOf(content, node);
        violations.push({
            rule: "no-drizzle-get",
            file: file.replaceAll("\\", "/"),
            line,
            column,
            message:
                "Drizzle .get() is forbidden; use .limit(1).all() or .all() instead.",
            snippet: snippetOf(content, node),
        });
    });

    return violations;
}

/** Rule 2: Forbid nested store.run(), external fetch(), or password hashing inside store.run(). */
export function checkNoUnsafeInStoreRun(
    file: string,
    content: string,
): ArchViolation[] {
    if (isTestFile(file) || !file.endsWith(".ts")) return [];
    const source = parseSource(file, content);
    const violations: ArchViolation[] = [];

    const checkInsideCallback = (
        callback: AstNode,
        outerReceiver: string,
    ): void => {
        walkAst(callback, (inner) => {
            if (inner.type !== "CallExpression" || !isAstNode(inner.callee)) {
                return;
            }
            const callee = inner.callee;

            // Nested store.run(...) on same receiver
            if (
                callee.type === "MemberExpression" &&
                getPropertyName(callee) === "run" &&
                isAstNode(callee.object) &&
                unwrapReceiverText(callee.object, content) === outerReceiver
            ) {
                const { line, column } = posOf(content, inner);
                violations.push({
                    rule: "no-unsafe-in-store-run",
                    file: file.replaceAll("\\", "/"),
                    line,
                    column,
                    message:
                        `Nested ${outerReceiver}.run() inside a DatabaseStore.run() callback deadlocks the FIFO queue.`,
                    snippet: snippetOf(content, inner),
                });
                return;
            }

            // External fetch()
            const isFetch =
                (callee.type === "Identifier" && callee.name === "fetch") ||
                (callee.type === "MemberExpression" &&
                    getPropertyName(callee) === "fetch" &&
                    isAstNode(callee.object) &&
                    callee.object.type === "Identifier" &&
                    callee.object.name === "globalThis");
            if (isFetch) {
                const { line, column } = posOf(content, inner);
                violations.push({
                    rule: "no-unsafe-in-store-run",
                    file: file.replaceAll("\\", "/"),
                    line,
                    column,
                    message:
                        "External fetch() is forbidden inside DatabaseStore.run() callbacks; fetch before entering the FIFO queue.",
                    snippet: snippetOf(content, inner),
                });
                return;
            }

            // Password hashing / KDF
            const calleeName = callee.type === "Identifier" &&
                    typeof callee.name === "string"
                ? callee.name
                : callee.type === "MemberExpression"
                ? getPropertyName(callee) ?? undefined
                : undefined;
            if (calleeName && PASSWORD_HASH_CALLEES.has(calleeName)) {
                const { line, column } = posOf(content, inner);
                violations.push({
                    rule: "no-unsafe-in-store-run",
                    file: file.replaceAll("\\", "/"),
                    line,
                    column,
                    message:
                        `Password hashing (${calleeName}) is forbidden inside DatabaseStore.run() callbacks; compute hashes outside the FIFO queue.`,
                    snippet: snippetOf(content, inner),
                });
            }
        });
    };

    walkAst(source, (node) => {
        if (node.type !== "CallExpression" || !isAstNode(node.callee)) return;
        if (node.callee.type !== "MemberExpression") return;
        if (getPropertyName(node.callee) !== "run") return;
        if (!isAstNode(node.callee.object)) return;
        if (!isStoreReceiver(node.callee.object, content)) return;
        const args = Array.isArray(node.arguments) ? node.arguments : [];
        const firstArg = args[0];
        if (
            !isAstNode(firstArg) ||
            (firstArg.type !== "ArrowFunctionExpression" &&
                firstArg.type !== "FunctionExpression") ||
            !isAstNode(firstArg.body)
        ) {
            return;
        }
        const outerReceiver = unwrapReceiverText(node.callee.object, content);
        checkInsideCallback(firstArg.body, outerReceiver);
    });

    return violations;
}

/** Rule 3: Forbid top-level `let` declarations in non-test `src/` files. */
export function checkNoModuleMutableLet(
    file: string,
    content: string,
): ArchViolation[] {
    if (isTestFile(file) || !file.endsWith(".ts")) return [];
    const source = parseSource(file, content);
    const body = Array.isArray(source.body) ? source.body : [];
    const violations: ArchViolation[] = [];

    for (const stmt of body) {
        if (!isAstNode(stmt)) continue;
        const isTopLevelLet =
            (stmt.type === "VariableDeclaration" && stmt.kind === "let") ||
            (stmt.type === "ExportNamedDeclaration" &&
                isAstNode(stmt.declaration) &&
                stmt.declaration.type === "VariableDeclaration" &&
                stmt.declaration.kind === "let");
        if (!isTopLevelLet) continue;
        const { line, column } = posOf(content, stmt);
        violations.push({
            rule: "no-module-mutable-let",
            file: file.replaceAll("\\", "/"),
            line,
            column,
            message:
                "Module-level mutable `let` is forbidden; encapsulate state in a class, closure, or injected dependency.",
            snippet: snippetOf(content, stmt),
        });
    }

    return violations;
}

/** Rule 4: Every `src/features/*\/*.route.ts` exports `register*Routes` and is imported & called in `src/app.ts`. */
export function checkFeatureRouteRegistration(
    routeFiles: readonly { file: string; content: string }[],
    appFile: { file: string; content: string },
): ArchViolation[] {
    const violations: ArchViolation[] = [];
    const appSource = parseSource(appFile.file, appFile.content);

    const importedNames = new Set<string>();
    const calledNames = new Set<string>();

    walkAst(appSource, (node) => {
        if (
            node.type === "ImportSpecifier" &&
            isAstNode(node.local) &&
            typeof node.local.name === "string"
        ) {
            importedNames.add(node.local.name);
        }
        if (
            node.type === "CallExpression" &&
            isAstNode(node.callee) &&
            node.callee.type === "Identifier" &&
            typeof node.callee.name === "string"
        ) {
            calledNames.add(node.callee.name);
        }
    });

    for (const { file, content } of routeFiles) {
        const source = parseSource(file, content);
        const body = Array.isArray(source.body) ? source.body : [];
        const exportedRegisters: string[] = [];
        for (const stmt of body) {
            if (
                isAstNode(stmt) &&
                stmt.type === "ExportNamedDeclaration" &&
                isAstNode(stmt.declaration) &&
                stmt.declaration.type === "FunctionDeclaration" &&
                isAstNode(stmt.declaration.id) &&
                typeof stmt.declaration.id.name === "string" &&
                /^register[A-Z]\w*Routes$/.test(stmt.declaration.id.name)
            ) {
                exportedRegisters.push(stmt.declaration.id.name);
            }
        }
        if (exportedRegisters.length === 0) {
            violations.push({
                rule: "feature-route-registration",
                file: file.replaceAll("\\", "/"),
                line: 1,
                column: 1,
                message:
                    "Feature route file must export a `register*Routes(routes, deps)` function.",
                snippet: file,
            });
            continue;
        }
        for (const fnName of exportedRegisters) {
            if (!importedNames.has(fnName) || !calledNames.has(fnName)) {
                violations.push({
                    rule: "feature-route-registration",
                    file: appFile.file.replaceAll("\\", "/"),
                    line: 1,
                    column: 1,
                    message:
                        `Route registrar '${fnName}' exported by ${file} must be imported and called in ${appFile.file}.`,
                    snippet: fnName,
                });
            }
        }
    }

    return violations;
}

/** Rule 5: Feature route files must use `c.success()` / `c.fail()` instead of raw `c.json()`. */
export function checkNoRawCJsonInRoutes(
    file: string,
    content: string,
): ArchViolation[] {
    const norm = file.replaceAll("\\", "/");
    if (isTestFile(norm) || !norm.endsWith(".route.ts")) return [];
    const source = parseSource(file, content);
    const violations: ArchViolation[] = [];

    walkAst(source, (node) => {
        if (node.type !== "CallExpression" || !isAstNode(node.callee)) return;
        if (node.callee.type !== "MemberExpression") return;
        if (getPropertyName(node.callee) !== "json") return;
        if (
            !isAstNode(node.callee.object) ||
            node.callee.object.type !== "Identifier" ||
            node.callee.object.name !== "c"
        ) {
            return;
        }
        const { line, column } = posOf(content, node);
        violations.push({
            rule: "no-raw-c-json-in-routes",
            file: norm,
            line,
            column,
            message:
                "Raw c.json() is forbidden in feature routes; use c.success() or c.fail() for consistent envelopes.",
            snippet: snippetOf(content, node),
        });
    });

    return violations;
}

/** Rule 6: Forbid `dangerouslySetInnerHTML` and require `rehype-sanitize` alongside `react-markdown`. */
export function checkNoUnsanitizedMarkdownOrInnerHtml(
    file: string,
    content: string,
): ArchViolation[] {
    const norm = file.replaceAll("\\", "/");
    if (isTestFile(norm) || !/\.tsx?$/.test(norm)) return [];
    const source = parseSource(file, content);
    const body = Array.isArray(source.body) ? source.body : [];
    const violations: ArchViolation[] = [];

    let reactMarkdownImport: AstNode | null = null;
    let hasRehypeSanitize = false;

    for (const stmt of body) {
        if (!isAstNode(stmt) || stmt.type !== "ImportDeclaration") continue;
        const spec = getStringLiteralValue(stmt.source);
        if (spec === "react-markdown") {
            reactMarkdownImport = stmt;
        } else if (spec === "rehype-sanitize") {
            hasRehypeSanitize = true;
        }
    }

    if (reactMarkdownImport && !hasRehypeSanitize) {
        const { line, column } = posOf(content, reactMarkdownImport);
        violations.push({
            rule: "no-unsanitized-markdown-or-innerhtml",
            file: norm,
            line,
            column,
            message:
                "Importing 'react-markdown' requires importing and applying 'rehype-sanitize'.",
            snippet: snippetOf(content, reactMarkdownImport),
        });
    }

    walkAst(source, (node) => {
        if (
            node.type === "JSXAttribute" &&
            isAstNode(node.name) &&
            node.name.type === "JSXIdentifier" &&
            node.name.name === "dangerouslySetInnerHTML"
        ) {
            const { line, column } = posOf(content, node);
            violations.push({
                rule: "no-unsanitized-markdown-or-innerhtml",
                file: norm,
                line,
                column,
                message:
                    "dangerouslySetInnerHTML is forbidden in web/src; render safe React nodes or sanitized Markdown.",
                snippet: "dangerouslySetInnerHTML",
            });
        }
    });

    return violations;
}

/** Rule 7: Forbid hardcoded numeric `px` media queries in `matchMedia(...)` outside breakpoints.ts. */
export function checkNoHardcodedMatchMediaPx(
    file: string,
    content: string,
): ArchViolation[] {
    const norm = file.replaceAll("\\", "/");
    if (
        isTestFile(norm) || !/\.tsx?$/.test(norm) ||
        norm.endsWith("design-system/breakpoints.ts")
    ) {
        return [];
    }
    const source = parseSource(file, content);
    const violations: ArchViolation[] = [];

    walkAst(source, (node) => {
        if (node.type !== "CallExpression" || !isAstNode(node.callee)) return;
        const callee = node.callee;
        const isMatchMedia =
            (callee.type === "Identifier" && callee.name === "matchMedia") ||
            (callee.type === "MemberExpression" &&
                getPropertyName(callee) === "matchMedia");
        if (!isMatchMedia) return;
        const args = Array.isArray(node.arguments) ? node.arguments : [];
        const arg = args[0];
        if (!isAstNode(arg)) return;
        const text = content.slice(arg.start, arg.end);
        if (/\d+\s*px/i.test(text)) {
            const { line, column } = posOf(content, node);
            violations.push({
                rule: "no-hardcoded-matchmedia-px",
                file: norm,
                line,
                column,
                message:
                    "Hardcoded numeric px media query in matchMedia() is forbidden; import constants from design-system/breakpoints.ts.",
                snippet: snippetOf(content, node),
            });
        }
    });

    return violations;
}

/** Rule 8: Verify `web/src/main.tsx` imports home-layouts.css -> global.css -> launcher.css in cascade order. */
export function checkCssCascadeImportOrder(
    file: string,
    content: string,
): ArchViolation[] {
    const source = parseSource(file, content);
    const body = Array.isArray(source.body) ? source.body : [];
    const requiredOrder = [
        "./features/home-layouts/home-layouts.css",
        "./styles/global.css",
        "./components/searcher/launcher.css",
    ];
    const positions = new Map<string, number>();

    body.forEach((stmt, idx) => {
        if (!isAstNode(stmt) || stmt.type !== "ImportDeclaration") return;
        const spec = getStringLiteralValue(stmt.source);
        if (spec && requiredOrder.includes(spec)) {
            positions.set(spec, idx);
        }
    });

    for (const req of requiredOrder) {
        if (!positions.has(req)) {
            return [{
                rule: "css-cascade-import-order",
                file: file.replaceAll("\\", "/"),
                line: 1,
                column: 1,
                message:
                    `Required stylesheet import '${req}' is missing from ${file}.`,
                snippet: req,
            }];
        }
    }

    const p0 = positions.get(requiredOrder[0])!;
    const p1 = positions.get(requiredOrder[1])!;
    const p2 = positions.get(requiredOrder[2])!;
    if (!(p0 < p1 && p1 < p2)) {
        return [{
            rule: "css-cascade-import-order",
            file: file.replaceAll("\\", "/"),
            line: 1,
            column: 1,
            message: `Stylesheet cascade order broken in ${file}: expected ${
                requiredOrder.join(" -> ")
            }.`,
            snippet: requiredOrder.join(" -> "),
        }];
    }

    return [];
}

/** Rule 9: Forbid `web/src/` (including tests) from importing backend `src/*`, `@internal/*`, or `@logger`. Only `@shared/*` is allowed. */
export function checkNoFrontendImportBackendSrc(
    file: string,
    content: string,
): ArchViolation[] {
    const norm = file.replaceAll("\\", "/");
    if (!/\.tsx?$/.test(norm)) return [];
    const source = parseSource(file, content);
    const violations: ArchViolation[] = [];
    const fileDir = dirname(norm).replaceAll("\\", "/");

    const checkSpecifier = (spec: string, node: AstNode) => {
        let forbiddenReason: string | null = null;

        if (
            spec === "@internal" ||
            spec.startsWith("@internal/") ||
            spec === "@logger"
        ) {
            forbiddenReason =
                `Frontend code must not import backend alias '${spec}'; move shared contracts to src/shared/ and import via '@shared/*'.`;
        } else if (spec === "src" || spec.startsWith("src/")) {
            forbiddenReason =
                `Frontend code must not import '${spec}' directly; move shared contracts to src/shared/ and import via '@shared/*'.`;
        } else if (spec.startsWith("./") || spec.startsWith("../")) {
            const resolved = normalizePosix(`${fileDir}/${spec}`).replace(
                /^\/+/,
                "",
            );
            if (resolved === "src" || resolved.startsWith("src/")) {
                forbiddenReason = resolved.startsWith("src/shared/")
                    ? `Frontend code must import shared modules via '@shared/*' instead of relative path '${spec}'.`
                    : `Frontend code must not import backend path '${resolved}' ('${spec}'); move shared contracts to src/shared/ and import via '@shared/*'.`;
            }
        }

        if (forbiddenReason) {
            const { line, column } = posOf(content, node);
            violations.push({
                rule: "no-frontend-import-backend-src",
                file: norm,
                line,
                column,
                message: forbiddenReason,
                snippet: snippetOf(content, node, 100),
            });
        }
    };

    walkAst(source, (node) => {
        if (
            node.type === "ImportDeclaration" ||
            node.type === "ExportNamedDeclaration" ||
            node.type === "ExportAllDeclaration"
        ) {
            const spec = getStringLiteralValue(node.source);
            if (spec !== null) checkSpecifier(spec, node);
            return;
        }
        if (node.type === "ImportExpression") {
            const spec = getStringLiteralValue(node.source);
            if (spec !== null) checkSpecifier(spec, node);
            return;
        }
        if (node.type === "TSImportType") {
            const spec = getStringLiteralValue(node.source) ??
                (isAstNode(node.argument) && node.argument.type === "TSLiteralType"
                    ? getStringLiteralValue(node.argument.literal)
                    : null);
            if (spec !== null) checkSpecifier(spec, node);
        }
    });

    return violations;
}

export async function scanArchitecture(
    rootDir = process.cwd(),
): Promise<ArchCheckResult> {
    const violations: ArchViolation[] = [];
    let totalFilesScanned = 0;

    const srcDir = join(rootDir, "src");
    const webSrcDir = join(rootDir, "web/src");
    const routeFiles: { file: string; content: string }[] = [];

    for (const filePath of await walkFiles(srcDir, [".ts"])) {
        if (isTestFile(filePath)) continue;
        totalFilesScanned++;
        const rel = relative(rootDir, filePath).replaceAll("\\", "/");
        const content = await readFile(filePath, "utf8");

        violations.push(...checkNoDrizzleGet(rel, content));
        violations.push(...checkNoUnsafeInStoreRun(rel, content));
        violations.push(...checkNoModuleMutableLet(rel, content));
        if (rel.startsWith("src/features/") && rel.endsWith(".route.ts")) {
            routeFiles.push({ file: rel, content });
            violations.push(...checkNoRawCJsonInRoutes(rel, content));
        }
    }

    const appRel = "src/app.ts";
    const appContent = await readFile(join(rootDir, appRel), "utf8");
    violations.push(
        ...checkFeatureRouteRegistration(routeFiles, {
            file: appRel,
            content: appContent,
        }),
    );

    for (const filePath of await walkFiles(webSrcDir, [".ts", ".tsx"])) {
        const rel = relative(rootDir, filePath).replaceAll("\\", "/");
        const content = await readFile(filePath, "utf8");
        totalFilesScanned++;

        // Rule 9 applies unconditionally to ALL web/src files, including tests.
        violations.push(...checkNoFrontendImportBackendSrc(rel, content));

        if (isTestFile(filePath)) continue;

        violations.push(...checkNoUnsanitizedMarkdownOrInnerHtml(rel, content));
        violations.push(...checkNoHardcodedMatchMediaPx(rel, content));
    }

    const mainTsxRel = "web/src/main.tsx";
    const mainTsxContent = await readFile(join(rootDir, mainTsxRel), "utf8");
    violations.push(...checkCssCascadeImportOrder(mainTsxRel, mainTsxContent));

    violations.sort((a, b) => {
        const f = a.file.localeCompare(b.file);
        if (f !== 0) return f;
        if (a.line !== b.line) return a.line - b.line;
        return a.column - b.column;
    });

    const byRule: Record<ArchRuleId, ArchViolation[]> = {
        "no-drizzle-get": [],
        "no-unsafe-in-store-run": [],
        "no-module-mutable-let": [],
        "feature-route-registration": [],
        "no-raw-c-json-in-routes": [],
        "no-unsanitized-markdown-or-innerhtml": [],
        "no-hardcoded-matchmedia-px": [],
        "css-cascade-import-order": [],
        "no-frontend-import-backend-src": [],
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

export function formatArchReport(result: ArchCheckResult): string {
    const lines: string[] = [];
    lines.push("============================================================");
    lines.push("Searcher Architecture Guard - Static Invariant Verification");
    lines.push("============================================================");
    lines.push(`Total scanned files: ${result.totalFilesScanned}`);
    lines.push(`Total violations:    ${result.violations.length}`);
    for (const [rule, list] of Object.entries(result.byRule)) {
        lines.push(`  ${rule.padEnd(36)} ${list.length}`);
    }
    lines.push("------------------------------------------------------------");
    if (result.violations.length > 0) {
        lines.push("\n[FAIL] ARCHITECTURE VIOLATIONS DETECTED:\n");
        for (const v of result.violations) {
            lines.push(`  [${v.rule}] ${v.file}:${v.line}:${v.column}`);
            lines.push(`    ${v.message}`);
            lines.push(`    Snippet: ${v.snippet}\n`);
        }
    } else {
        lines.push("\n[PASS] All architecture invariants passed.");
    }
    lines.push("============================================================");
    return lines.join("\n");
}
