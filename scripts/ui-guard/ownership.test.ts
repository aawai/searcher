import { assertEquals } from "@std/assert";
import {
    checkNativeFormControl,
    checkRuleC_UndefinedCssTokens,
    checkRuleD_NativeConfirm,
} from "./ownership.ts";

Deno.test("undefined-css-token: detects undefined vars and allows tokens.css, local, and runtime vars", () => {
    const tokensCss = `:root { --surface: #fff; --space-2: 8px; }`;
    const cssFiles = [
        {
            file: "web/src/features/demo/demo.css",
            content: `
                .demo {
                    --local-pad: 12px;
                    background: var(--surface);
                    padding: var(--local-pad);
                    margin: var(--space-2);
                    background-image: var(--wallpaper-image);
                    color: var(--missing-color);
                }
            `,
        },
    ];
    const tsxFiles = [
        {
            file: "web/src/features/demo/Demo.tsx",
            content: `
                const EXTRA_CLS = "border-[var(--missing-cva-token)] bg-[var(--surface)]";
                export function Demo({ extra }: { extra: string }) {
                    return (
                        <div
                            className={\`bg-[var(--non-existent)] text-[var(--surface)] \${extra} \${EXTRA_CLS}\`}
                            style={{ color: "var(--missing-tsx-token)", margin: "var(--space-2)" }}
                        />
                    );
                }
            `,
        },
    ];

    const violations = checkRuleC_UndefinedCssTokens(
        cssFiles,
        tokensCss,
        tsxFiles,
    );
    assertEquals(violations.length, 4);
    assertEquals(
        violations.every((v) => v.rule === "undefined-css-token"),
        true,
    );
    assertEquals(
        violations.map((v) => v.snippet),
        [
            "var(--missing-color)",
            "var(--missing-cva-token)",
            "var(--non-existent)",
            "var(--missing-tsx-token)",
        ],
    );
});

Deno.test("native-destructive-confirm: blocks confirm(), alert(), prompt() (and window/globalThis variants) in non-test files", () => {
    const code = `
        export function onDelete(helper: { alert: () => void; prompt: () => void }) {
            helper.alert();
            helper.prompt();
            if (confirm("Sure?")) return true;
            if (window.confirm("Really?")) return true;
            if (globalThis.confirm("Final?")) return true;
            alert("Saved");
            window.alert("Oops");
            globalThis["alert"]("Warn");
            prompt("Name?");
            window.prompt("Again?");
            globalThis.prompt("Final?");
            return false;
        }
    `;
    const violations = checkRuleD_NativeConfirm(
        "web/src/features/demo/Demo.tsx",
        code,
    );
    assertEquals(violations.length, 9);
    assertEquals(
        violations.map((v) => v.rule),
        Array(9).fill("native-destructive-confirm"),
    );
    assertEquals(
        violations.map((v) => v.snippet),
        [
            "confirm(...)",
            "window.confirm(...)",
            "globalThis.confirm(...)",
            "alert(...)",
            "window.alert(...)",
            "globalThis.alert(...)",
            "prompt(...)",
            "window.prompt(...)",
            "globalThis.prompt(...)",
        ],
    );

    // Test files are exempt
    const testViolations = checkRuleD_NativeConfirm(
        "web/src/features/demo/Demo.test.tsx",
        code,
    );
    assertEquals(testViolations.length, 0);
});

Deno.test("native-form-control: blocks native checkbox/radio/range outside components/ui and NoteMarkdown", () => {
    const code = `
        export function Form() {
            return (
                <>
                    <input type="checkbox" />
                    <input type="radio" />
                    <input type="range" />
                    <input type="text" />
                </>
            );
        }
    `;
    const violations = checkNativeFormControl(
        "web/src/features/demo/Form.tsx",
        code,
    );
    assertEquals(violations.length, 3);
    assertEquals(
        violations.map((v) => v.rule),
        ["native-form-control", "native-form-control", "native-form-control"],
    );

    assertEquals(
        checkNativeFormControl("web/src/components/ui/checkbox.tsx", code)
            .length,
        0,
    );
    assertEquals(
        checkNativeFormControl(
            "web/src/components/searcher/NoteMarkdown.tsx",
            code,
        ).length,
        0,
    );
});
