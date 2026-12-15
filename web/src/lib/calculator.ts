export interface CalculatorResult {
    expression: string;
    value: number;
    formatted: string;
}

const MAX_EXPRESSION_LENGTH = 200;
const MAX_PAREN_DEPTH = 32;

type Token =
    | { type: "number"; value: number }
    | { type: "op"; op: "+" | "-" | "*" | "/" }
    | { type: "lparen" }
    | { type: "rparen" };

function tokenizeArithmetic(input: string): Token[] | null {
    const tokens: Token[] = [];
    for (let i = 0; i < input.length;) {
        const ch = input[i];
        if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
            i++;
        } else if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
            tokens.push({ type: "op", op: ch });
            i++;
        } else if (ch === "(" || ch === ")") {
            tokens.push({ type: ch === "(" ? "lparen" : "rparen" });
            i++;
        } else if ((ch >= "0" && ch <= "9") || ch === ".") {
            let dots = 0;
            let digits = 0;
            const start = i;
            while (i < input.length) {
                const c = input[i];
                if (c >= "0" && c <= "9") digits++;
                else if (c === ".") {
                    if (++dots > 1) return null;
                } else break;
                i++;
            }
            const value = digits > 0 ? Number(input.slice(start, i)) : NaN;
            if (!Number.isFinite(value)) return null;
            tokens.push({ type: "number", value });
        } else {
            return null;
        }
    }
    return tokens;
}

function normalizeZero(value: number): number {
    return Object.is(value, -0) ? 0 : value;
}

/**
 * Safely evaluates a pure arithmetic expression supporting only `+`, `-`, `*`,
 * `/`, parentheses, unary signs, and decimal numbers. Never uses eval/Function.
 * Returns null for plain numbers without operators, syntax errors, division by
 * zero, non-finite results, or disallowed characters.
 */
export function evaluateArithmetic(raw: string): CalculatorResult | null {
    const expression = raw.trim();
    if (!expression || expression.length > MAX_EXPRESSION_LENGTH) return null;

    const tokens = tokenizeArithmetic(expression);
    if (!tokens || tokens.length === 0) return null;

    let cursor = 0;
    let depth = 0;
    let hasBinaryOp = false;

    const peek = (): Token | undefined => tokens[cursor];

    function parseExpression(): number | null {
        let left = parseTerm();
        if (left === null) return null;
        while (true) {
            const next = peek();
            if (next?.type === "op" && (next.op === "+" || next.op === "-")) {
                cursor++;
                hasBinaryOp = true;
                const right = parseTerm();
                if (right === null) return null;
                left = next.op === "+" ? left + right : left - right;
                if (!Number.isFinite(left)) return null;
            } else {
                break;
            }
        }
        return left;
    }

    function parseTerm(): number | null {
        let left = parseFactor();
        if (left === null) return null;
        while (true) {
            const next = peek();
            if (next?.type === "op" && (next.op === "*" || next.op === "/")) {
                cursor++;
                hasBinaryOp = true;
                const right = parseFactor();
                if (right === null) return null;
                if (next.op === "/") {
                    if (right === 0) return null;
                    left = left / right;
                } else {
                    left = left * right;
                }
                if (!Number.isFinite(left)) return null;
            } else {
                break;
            }
        }
        return left;
    }

    function parseFactor(): number | null {
        const next = peek();
        if (!next) return null;

        if (next.type === "op" && (next.op === "+" || next.op === "-")) {
            cursor++;
            const operand = parseFactor();
            if (operand === null) return null;
            return next.op === "-" ? -operand : operand;
        }

        if (next.type === "number") {
            cursor++;
            return next.value;
        }

        if (next.type === "lparen") {
            depth++;
            if (depth > MAX_PAREN_DEPTH) return null;
            cursor++;
            const value = parseExpression();
            if (value === null) return null;
            if (peek()?.type !== "rparen") return null;
            cursor++;
            depth--;
            return value;
        }

        return null;
    }

    const value = parseExpression();
    if (value === null || cursor !== tokens.length || !hasBinaryOp) {
        return null;
    }
    if (!Number.isFinite(value)) return null;

    const normalized = normalizeZero(value);
    return {
        expression,
        value: normalized,
        formatted: String(normalizeZero(Number(normalized.toPrecision(12)))),
    };
}
