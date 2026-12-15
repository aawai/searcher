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

import ts from "typescript";
import { walk } from "@std/fs/walk";
import { dirname } from "@std/path/dirname";
import { join } from "@std/path/join";
import { normalize as normalizePosix } from "@std/path/posix/normalize";
import { relative } from "@std/path/relative";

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

function parseSource(file: string, content: string): ts.SourceFile {
    return ts.createSourceFile(
        file,
        content,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
}

function visitNodes(node: ts.Node, visitor: (node: ts.Node) => void): void {
    visitor(node);
    ts.forEachChild(node, (child) => visitNodes(child, visitor));
}

function posOf(
    source: ts.SourceFile,
    node: ts.Node,
): { line: number; column: number } {
    const { line, character } = source.getLineAndCharacterOfPosition(
        node.getStart(source),
    );
    return { line: line + 1, column: character + 1 };
}

function isTestFile(file: string): boolean {
    const norm = file.replaceAll("\\", "/");
    return /\.(test|spec)\.tsx?$/.test(norm) || norm.includes("/__tests__/") ||
        norm.includes("/testing/");
}

function unwrapReceiverText(
    expr: ts.Expression,
    source: ts.SourceFile,
): string {
    return expr.getText(source).replace(/\s+/g, "");
}

function isStoreReceiver(expr: ts.Expression, source: ts.SourceFile): boolean {
    if (expr.kind === ts.SyntaxKind.ThisKeyword) return true;
    if (ts.isIdentifier(expr)) {
        return STORE_RECEIVER_NAMES.has(expr.text);
    }
    if (ts.isPropertyAccessExpression(expr)) {
        const name = expr.name.text;
        return name === "store" || name === "dbStore" || name === "#store";
    }
    const text = unwrapReceiverText(expr, source);
    return text.endsWith(".store") || text.endsWith(".dbStore");
}

function isDrizzleChainRoot(expr: ts.Expression): boolean {
    let cur: ts.Expression = expr;
    let sawDrizzleMethod = false;
    while (
        ts.isCallExpression(cur) &&
        ts.isPropertyAccessExpression(cur.expression)
    ) {
        const methodName = cur.expression.name.text;
        if (DRIZZLE_CHAIN_METHODS.has(methodName)) {
            sawDrizzleMethod = true;
        }
        cur = cur.expression.expression;
    }
    if (!sawDrizzleMethod) return false;
    if (ts.isIdentifier(cur)) {
        return cur.text === "db" || cur.text === "tx" ||
            cur.text.endsWith("Db");
    }
    if (ts.isPropertyAccessExpression(cur)) {
        return cur.name.text === "db" || cur.name.text === "tx";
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

    visitNodes(source, (node) => {
        if (!ts.isCallExpression(node)) return;
        if (!ts.isPropertyAccessExpression(node.expression)) return;
        if (node.expression.name.text !== "get") return;
        if (!isDrizzleChainRoot(node.expression.expression)) return;

        const { line, column } = posOf(source, node);
        violations.push({
            rule: "no-drizzle-get",
            file: file.replaceAll("\\", "/"),
            line,
            column,
            message:
                "Drizzle .get() is forbidden; use .limit(1).all() or .all() instead.",
            snippet: node.getText(source).slice(0, 80),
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
        callback: ts.Node,
        outerReceiver: string,
    ): void => {
        visitNodes(callback, (inner) => {
            if (!ts.isCallExpression(inner)) return;
            const callee = inner.expression;

            // Nested store.run(...) on same receiver
            if (
                ts.isPropertyAccessExpression(callee) &&
                callee.name.text === "run" &&
                unwrapReceiverText(callee.expression, source) === outerReceiver
            ) {
                const { line, column } = posOf(source, inner);
                violations.push({
                    rule: "no-unsafe-in-store-run",
                    file: file.replaceAll("\\", "/"),
                    line,
                    column,
                    message:
                        `Nested ${outerReceiver}.run() inside a DatabaseStore.run() callback deadlocks the FIFO queue.`,
                    snippet: inner.getText(source).slice(0, 80),
                });
                return;
            }

            // External fetch()
            const isFetch =
                (ts.isIdentifier(callee) && callee.text === "fetch") ||
                (ts.isPropertyAccessExpression(callee) &&
                    callee.name.text === "fetch" &&
                    ts.isIdentifier(callee.expression) &&
                    callee.expression.text === "globalThis");
            if (isFetch) {
                const { line, column } = posOf(source, inner);
                violations.push({
                    rule: "no-unsafe-in-store-run",
                    file: file.replaceAll("\\", "/"),
                    line,
                    column,
                    message:
                        "External fetch() is forbidden inside DatabaseStore.run() callbacks; fetch before entering the FIFO queue.",
                    snippet: inner.getText(source).slice(0, 80),
                });
                return;
            }

            // Password hashing / KDF
            const calleeName = ts.isIdentifier(callee)
                ? callee.text
                : ts.isPropertyAccessExpression(callee)
                ? callee.name.text
                : undefined;
            if (calleeName && PASSWORD_HASH_CALLEES.has(calleeName)) {
                const { line, column } = posOf(source, inner);
                violations.push({
                    rule: "no-unsafe-in-store-run",
                    file: file.replaceAll("\\", "/"),
                    line,
                    column,
                    message:
                        `Password hashing (${calleeName}) is forbidden inside DatabaseStore.run() callbacks; compute hashes outside the FIFO queue.`,
                    snippet: inner.getText(source).slice(0, 80),
                });
            }
        });
    };

    visitNodes(source, (node) => {
        if (!ts.isCallExpression(node)) return;
        if (!ts.isPropertyAccessExpression(node.expression)) return;
        if (node.expression.name.text !== "run") return;
        if (!isStoreReceiver(node.expression.expression, source)) return;
        const firstArg = node.arguments[0];
        if (
            !firstArg ||
            (!ts.isArrowFunction(firstArg) &&
                !ts.isFunctionExpression(firstArg))
        ) {
            return;
        }
        const outerReceiver = unwrapReceiverText(
            node.expression.expression,
            source,
        );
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
    const violations: ArchViolation[] = [];

    for (const stmt of source.statements) {
        if (!ts.isVariableStatement(stmt)) continue;
        if ((stmt.declarationList.flags & ts.NodeFlags.Let) === 0) continue;
        const { line, column } = posOf(source, stmt);
        violations.push({
            rule: "no-module-mutable-let",
            file: file.replaceAll("\\", "/"),
            line,
            column,
            message:
                "Module-level mutable `let` is forbidden; encapsulate state in a class, closure, or injected dependency.",
            snippet: stmt.getText(source).slice(0, 80),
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

    visitNodes(appSource, (node) => {
        if (ts.isImportSpecifier(node)) {
            importedNames.add(node.name.text);
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
            calledNames.add(node.expression.text);
        }
    });

    for (const { file, content } of routeFiles) {
        const source = parseSource(file, content);
        const exportedRegisters: string[] = [];
        for (const stmt of source.statements) {
            if (
                ts.isFunctionDeclaration(stmt) &&
                stmt.name &&
                /^register[A-Z]\w*Routes$/.test(stmt.name.text) &&
                stmt.modifiers?.some((m) =>
                    m.kind === ts.SyntaxKind.ExportKeyword
                )
            ) {
                exportedRegisters.push(stmt.name.text);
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

    visitNodes(source, (node) => {
        if (!ts.isCallExpression(node)) return;
        if (!ts.isPropertyAccessExpression(node.expression)) return;
        if (node.expression.name.text !== "json") return;
        if (
            !ts.isIdentifier(node.expression.expression) ||
            node.expression.expression.text !== "c"
        ) {
            return;
        }
        const { line, column } = posOf(source, node);
        violations.push({
            rule: "no-raw-c-json-in-routes",
            file: norm,
            line,
            column,
            message:
                "Raw c.json() is forbidden in feature routes; use c.success() or c.fail() for consistent envelopes.",
            snippet: node.getText(source).slice(0, 80),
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
    const violations: ArchViolation[] = [];

    let reactMarkdownImport: ts.ImportDeclaration | null = null;
    let hasRehypeSanitize = false;

    for (const stmt of source.statements) {
        if (!ts.isImportDeclaration(stmt)) continue;
        if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
        const spec = stmt.moduleSpecifier.text;
        if (spec === "react-markdown") {
            reactMarkdownImport = stmt;
        } else if (spec === "rehype-sanitize") {
            hasRehypeSanitize = true;
        }
    }

    if (reactMarkdownImport && !hasRehypeSanitize) {
        const { line, column } = posOf(source, reactMarkdownImport);
        violations.push({
            rule: "no-unsanitized-markdown-or-innerhtml",
            file: norm,
            line,
            column,
            message:
                "Importing 'react-markdown' requires importing and applying 'rehype-sanitize'.",
            snippet: reactMarkdownImport.getText(source).slice(0, 80),
        });
    }

    visitNodes(source, (node) => {
        if (
            ts.isJsxAttribute(node) &&
            node.name.getText(source) === "dangerouslySetInnerHTML"
        ) {
            const { line, column } = posOf(source, node);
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

    visitNodes(source, (node) => {
        if (!ts.isCallExpression(node)) return;
        const callee = node.expression;
        const isMatchMedia =
            (ts.isIdentifier(callee) && callee.text === "matchMedia") ||
            (ts.isPropertyAccessExpression(callee) &&
                callee.name.text === "matchMedia");
        if (!isMatchMedia) return;
        const arg = node.arguments[0];
        if (!arg) return;
        const text = arg.getText(source);
        if (/\d+\s*px/i.test(text)) {
            const { line, column } = posOf(source, node);
            violations.push({
                rule: "no-hardcoded-matchmedia-px",
                file: norm,
                line,
                column,
                message:
                    "Hardcoded numeric px media query in matchMedia() is forbidden; import constants from design-system/breakpoints.ts.",
                snippet: node.getText(source).slice(0, 80),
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
    const requiredOrder = [
        "./features/home-layouts/home-layouts.css",
        "./styles/global.css",
        "./components/searcher/launcher.css",
    ];
    const positions = new Map<string, number>();

    source.statements.forEach((stmt, idx) => {
        if (
            ts.isImportDeclaration(stmt) &&
            ts.isStringLiteral(stmt.moduleSpecifier)
        ) {
            const spec = stmt.moduleSpecifier.text;
            if (requiredOrder.includes(spec)) {
                positions.set(spec, idx);
            }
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

    const checkSpecifier = (spec: string, node: ts.Node) => {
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
            const { line, column } = posOf(source, node);
            violations.push({
                rule: "no-frontend-import-backend-src",
                file: norm,
                line,
                column,
                message: forbiddenReason,
                snippet: node.getText(source).slice(0, 100),
            });
        }
    };

    visitNodes(source, (node) => {
        if (
            (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
            node.moduleSpecifier &&
            ts.isStringLiteral(node.moduleSpecifier)
        ) {
            checkSpecifier(node.moduleSpecifier.text, node);
            return;
        }
        if (
            ts.isCallExpression(node) &&
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            node.arguments.length > 0 &&
            ts.isStringLiteral(node.arguments[0])
        ) {
            checkSpecifier(node.arguments[0].text, node);
            return;
        }
        if (
            ts.isImportTypeNode(node) &&
            ts.isLiteralTypeNode(node.argument) &&
            ts.isStringLiteral(node.argument.literal)
        ) {
            checkSpecifier(node.argument.literal.text, node);
        }
    });

    return violations;
}

export async function scanArchitecture(
    rootDir = Deno.cwd(),
): Promise<ArchCheckResult> {
    const violations: ArchViolation[] = [];
    let totalFilesScanned = 0;

    const srcDir = join(rootDir, "src");
    const webSrcDir = join(rootDir, "web/src");
    const routeFiles: { file: string; content: string }[] = [];

    for await (
        const entry of walk(srcDir, {
            includeDirs: false,
            exts: [".ts"],
        })
    ) {
        if (isTestFile(entry.path)) continue;
        totalFilesScanned++;
        const rel = relative(rootDir, entry.path).replaceAll("\\", "/");
        const content = await Deno.readTextFile(entry.path);

        violations.push(...checkNoDrizzleGet(rel, content));
        violations.push(...checkNoUnsafeInStoreRun(rel, content));
        violations.push(...checkNoModuleMutableLet(rel, content));
        if (rel.startsWith("src/features/") && rel.endsWith(".route.ts")) {
            routeFiles.push({ file: rel, content });
            violations.push(...checkNoRawCJsonInRoutes(rel, content));
        }
    }

    const appRel = "src/app.ts";
    const appContent = await Deno.readTextFile(join(rootDir, appRel));
    violations.push(
        ...checkFeatureRouteRegistration(routeFiles, {
            file: appRel,
            content: appContent,
        }),
    );

    for await (
        const entry of walk(webSrcDir, {
            includeDirs: false,
            exts: [".ts", ".tsx"],
        })
    ) {
        const rel = relative(rootDir, entry.path).replaceAll("\\", "/");
        const content = await Deno.readTextFile(entry.path);
        totalFilesScanned++;

        // Rule 9 applies unconditionally to ALL web/src files, including tests.
        violations.push(...checkNoFrontendImportBackendSrc(rel, content));

        if (isTestFile(entry.path)) continue;

        violations.push(...checkNoUnsanitizedMarkdownOrInnerHtml(rel, content));
        violations.push(...checkNoHardcodedMatchMediaPx(rel, content));
    }

    const mainTsxRel = "web/src/main.tsx";
    const mainTsxContent = await Deno.readTextFile(join(rootDir, mainTsxRel));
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
