import { assertEquals } from "@std/assert";
import {
    checkAccentOnNeutralSurface,
    checkAccentRawMix,
    checkNativeFormControl,
    checkRuleC_UndefinedCssTokens,
    checkRuleD_NativeConfirm,
    checkSemanticAccentMismatch,
    checkTouchFontOnNonInput,
    checkTouchHitVisualBloat,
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

Deno.test("touch-hit-visual-bloat: blocks box-model use of --touch-hit-size / --control-touch-target outside whitelist", () => {
    const cssFiles = [
        {
            file: "web/src/features/demo/demo.css",
            content: `
                .demo-bad {
                    min-height: var(--touch-hit-size);
                    width: var(--control-touch-target);
                    padding-inline-end: var(--touch-hit-size);
                    flex-basis: calc(var(--touch-hit-size) * 2);
                }
                .demo-good {
                    min-height: var(--control-height);
                    --touch-target-size: var(--touch-hit-size);
                }
                .demo-good::after {
                    inset: calc((100% - var(--touch-hit-size)) / 2);
                }
            `,
        },
        {
            file: "web/src/components/searcher/pane-resize-handle.css",
            content: `.pane-resize-handle { width: var(--touch-hit-size); }`,
        },
        {
            file: "web/src/components/searcher/launcher.css",
            content: `.launcher-folder-background { min-width: var(--touch-hit-size); }`,
        },
    ];
    const tsxFiles = [
        {
            file: "web/src/features/demo/Demo.tsx",
            content: `
                const EXTRA_CLS = "min-h-[var(--touch-hit-size)]";
                export function Demo() {
                    return <div className={\`min-h-[var(--touch-hit-size)] \${EXTRA_CLS}\`} style={{ width: "var(--control-touch-target)" }} />;
                }
            `,
        },
        {
            file: "web/src/features/dock/WorkspaceDock.tsx",
            content: `
                export function DockBall() {
                    return <button className="min-h-[var(--touch-hit-size)] min-w-[var(--touch-hit-size)]" />;
                }
            `,
        },
    ];

    const violations = checkTouchHitVisualBloat(cssFiles, tsxFiles);
    assertEquals(violations.length, 7);
    assertEquals(
        violations.every((v) => v.rule === "touch-hit-visual-bloat"),
        true,
    );
});

Deno.test("touch-font-on-non-input: blocks --font-input-touch-size on non-text-input triggers", () => {
    const cssFiles = [
        {
            file: "web/src/components/ui/primitives.css",
            content: `
                @media (pointer: coarse) {
                    :is(.cn-input, .cn-textarea, [data-slot="native-select"], [data-slot="select-trigger"]) {
                        font-size: var(--font-input-touch-size);
                    }
                    @supports (-webkit-touch-callout: none) {
                        :is(.cn-input, .cn-textarea, [data-slot="native-select"]) {
                            font-size: var(--font-input-touch-size);
                        }
                    }
                }
            `,
        },
        {
            file: "web/src/features/demo/demo.css",
            content: `
                .button { font-size: var(--font-input-touch-size); }
                [data-slot="select-trigger"] { font-size: var(--font-input-touch-size) }
            `,
        },
    ];

    const violations = checkTouchFontOnNonInput(cssFiles);
    assertEquals(violations.length, 3);
    assertEquals(
        violations.every((v) => v.rule === "touch-font-on-non-input"),
        true,
    );
});

Deno.test("accent-on-neutral-surface: enforces global and standard neutral surfaces with vivid/high-contrast exemptions", () => {
    const cssFiles = [
        {
            file: "web/src/design-system/tokens.css",
            content: `
                :root {
                    --surface-code-well: #F6F7F9;
                    --surface-user-note: #FAFAFB;
                    --surface-chip: color-mix(in oklab, var(--accent) 3%, transparent);
                    --window-sidebar-active-bg: color-mix(in oklab, var(--accent) 6%, rgb(15 23 42 / 0.065));
                }
                [data-visual-style="vivid"]:not([data-contrast="more"]) {
                    --surface-user-note: var(--accent);
                    --window-sidebar-active-bg: var(--accent-soft);
                    --dock-active-bg: var(--accent);
                    --surface-code-well: color-mix(in oklab, var(--accent) 2%, #F6F7F9);
                }
                [data-contrast="more"] {
                    --surface-code-well: var(--accent-soft);
                    --surface-user-note: var(--accent-soft);
                    --window-sidebar-active-bg: var(--accent-soft);
                }
            `,
        },
    ];

    const violations = checkAccentOnNeutralSurface(cssFiles);
    assertEquals(violations.length, 3);
    assertEquals(
        violations.map((v) => v.rule),
        [
            "accent-on-neutral-surface",
            "accent-on-neutral-surface",
            "accent-on-neutral-surface",
        ],
    );
    assertEquals(
        violations.map((v) => v.snippet.split(":")[0].trim()),
        [
            "--surface-chip",
            "--window-sidebar-active-bg",
            "--surface-code-well",
        ],
    );
});

Deno.test("accent-raw-mix: catches multi-line color-mix with --accent/--ring and allows tokens.css, home-masthead.css, design-lab, and ink mixes", () => {
    const cssFiles = [
        {
            file: "web/src/design-system/tokens.css",
            content: `:root { --accent-soft: color-mix(in srgb, var(--accent) 9%, var(--surface)); }`,
        },
        {
            file: "web/src/features/home-masthead/home-masthead.css",
            content: `.masthead { background: color-mix(in oklab, var(--accent) 28%, transparent); }`,
        },
        {
            file: "web/src/design-lab/palette-lab.css",
            content: `.lab { background: color-mix(in srgb, var(--accent) 12%, transparent); }`,
        },
        {
            file: "web/src/features/ask/ask-workspace.css",
            content: `
                .bubble {
                    background: color-mix(in srgb, var(--surface-user-note-ink) 14%, transparent);
                    border-color: color-mix(
                        in oklab,
                        var(--ring) 42%,
                        transparent
                    );
                }
                .chip {
                    background: color-mix(in srgb, var(--accent) 12%, transparent);
                }
            `,
        },
    ];

    const violations = checkAccentRawMix(cssFiles);
    assertEquals(violations.length, 2);
    assertEquals(
        violations.every((v) => v.rule === "accent-raw-mix"),
        true,
    );
    assertEquals(violations[0].line, 4);
    assertEquals(violations[1].line, 11);
});

Deno.test("semantic-accent-mismatch: flags same-rule mixing of --accent-soft and status tokens without nested false positives", () => {
    const cssFiles = [
        {
            file: "web/src/features/demo/demo.css",
            content: `
                .bad-badge {
                    background: var(--accent-soft);
                    color: var(--success);
                }
                .good-badge {
                    background: var(--success-soft);
                    color: var(--success);
                }
                .parent-ok {
                    background: var(--accent-soft);
                    .child-status {
                        color: var(--danger);
                    }
                }
            `,
        },
    ];

    const violations = checkSemanticAccentMismatch(cssFiles);
    assertEquals(violations.length, 1);
    assertEquals(violations[0].rule, "semantic-accent-mismatch");
    assertEquals(violations[0].message.includes(".bad-badge"), true);
});

Deno.test("accent guards ignore braces and semicolons inside CSS string literals", () => {
    const cssFiles = [
        {
            file: "web/src/features/demo/strings.css",
            content: `
                .quoted::after {
                    content: "; { } \\"still-string; }\\"";
                    background: var(--accent-soft);
                }
                .next-status {
                    color: var(--danger);
                }
            `,
        },
        {
            file: "web/src/design-system/tokens.css",
            content: `
                [data-visual-style="vivid"] {
                    --surface-user-note: var(--accent);
                }
                .note::before {
                    content: "; }";
                }
                [data-visual-style="vivid"] {
                    --window-sidebar-active-bg: var(--accent-soft);
                }
            `,
        },
    ];

    assertEquals(checkSemanticAccentMismatch(cssFiles), []);
    assertEquals(checkAccentOnNeutralSurface(cssFiles), []);
});

Deno.test("design-system/themes/*.css: supports undefined-token merge, raw-mix allowlist, and per-style neutral surface rules", () => {
    const cssFiles = [
        {
            file: "web/src/design-system/themes/nocturne.css",
            content: `
                [data-visual-style="nocturne"] {
                    --nocturne-rim: color-mix(in srgb, var(--accent) 12%, transparent);
                    --surface-user-note: var(--accent);
                }
            `,
        },
        {
            file: "web/src/design-system/themes/retro.css",
            content: `
                [data-visual-style="retro"] {
                    --retro-rim: color-mix(in srgb, var(--accent) 16%, transparent);
                    --surface-user-note: var(--accent);
                    --surface-code-well: color-mix(in srgb, var(--accent) 4%, #141B36);
                }
            `,
        },
        {
            file: "web/src/features/demo/demo.css",
            content: `.demo { border-color: var(--nocturne-rim); }`,
        },
    ];
    const mergedTokens = ":root { --accent: #1d4ed8; }\n" +
        cssFiles[0].content + "\n" + cssFiles[1].content;
    assertEquals(
        checkRuleC_UndefinedCssTokens(cssFiles, mergedTokens),
        [],
    );
    assertEquals(checkAccentRawMix(cssFiles), []);

    const neutralViolations = checkAccentOnNeutralSurface(cssFiles);
    assertEquals(neutralViolations.length, 2);
    assertEquals(
        neutralViolations.map((v) => v.file),
        [
            "web/src/design-system/themes/nocturne.css",
            "web/src/design-system/themes/retro.css",
        ],
    );
    assertEquals(
        neutralViolations.map((v) => v.snippet.split(":")[0].trim()),
        ["--surface-user-note", "--surface-code-well"],
    );
});
