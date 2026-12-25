import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { evaluateArithmetic } from "./calculator.ts";

test("evaluateArithmetic computes valid arithmetic and formats precision cleanly", () => {
    const cases: Array<[string, string, number]> = [
        ["128*32", "4096", 4096],
        ["1 + 2", "3", 3],
        ["(2 + 3) * 4", "20", 20],
        ["10 / 4", "2.5", 2.5],
        ["0.1 + 0.2", "0.3", 0.1 + 0.2],
        ["-3 + 5", "2", 2],
        ["0 * -5", "0", 0],
    ];
    for (const [expr, formatted, value] of cases) {
        const res = evaluateArithmetic(expr);
        assertEquals(res?.expression, expr.trim());
        assertEquals(res?.formatted, formatted);
        assertEquals(res?.value, value);
    }
});

test("evaluateArithmetic rejects plain numbers, unsafe strings and malformed syntax", () => {
    for (
        const input of [
            "",
            "   ",
            "42",
            "-42",
            "(42)",
            "1 / 0",
            "1 +",
            "(1 + 2",
            "1 + alert(1)",
            "2 ** 3",
            "(".repeat(35) + "1+1" + ")".repeat(35),
        ]
    ) {
        assertEquals(
            evaluateArithmetic(input),
            null,
            `expected null: ${input}`,
        );
    }
});
