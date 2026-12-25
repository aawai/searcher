import { assertEquals } from "@std/assert";
import type { ReactElement } from "react";
import ReactDOMServer from "react-dom/server";
import { THEME_IDS } from "@shared/contracts.ts";
import { Button } from "../ui/button.tsx";
import { DialogFooter } from "../ui/dialog.tsx";
import { Input } from "../ui/input.tsx";
import { Switch } from "../ui/switch.tsx";
import { ThemeToggle } from "./AppearancePicker.tsx";
import { ThemeCelestialIcon } from "./ThemeCelestialIcon.tsx";
import { SecretInput } from "./SecretInput.tsx";
import {
    EmptyState,
    FormField,
    SearchField,
} from "./semantic.tsx";

function assertHtml(
    node: ReactElement,
    present: readonly string[],
    absent: readonly string[] = [],
): void {
    const html = ReactDOMServer.renderToString(node);
    for (const s of present) {
        assertEquals(html.includes(s), true, `missing: ${s}`);
    }
    for (const s of absent) {
        assertEquals(html.includes(s), false, `unexpected: ${s}`);
    }
}

Deno.test("SearchField: renders clear button only when non-empty and enabled", () => {
    assertHtml(
        <SearchField
            value=""
            onValueChange={() => {}}
            placeholder="搜索"
            aria-label="筛选"
        />,
        ['type="search"'],
        ['aria-label="清除搜索"'],
    );
    assertHtml(
        <SearchField
            value="hello"
            onValueChange={() => {}}
            placeholder="搜索"
            clearLabel="清空筛选"
            aria-label="筛选"
        />,
        ['aria-label="清空筛选"'],
    );
    assertHtml(
        <SearchField
            value="hello"
            onValueChange={() => {}}
            placeholder="搜索"
            disabled
            aria-label="筛选"
        />,
        [],
        ['aria-label="清除搜索"'],
    );
});

Deno.test("SecretInput: toggles password input type and accessible pressed label", () => {
    assertHtml(
        <SecretInput placeholder="输入密码" aria-label="密码" />,
        ['type="password"', 'aria-pressed="false"', 'aria-label="显示密码"'],
    );
    assertHtml(
        <SecretInput
            defaultVisible
            placeholder="输入密钥"
            showLabel="显示密钥"
            hideLabel="隐藏密钥"
            aria-label="密钥"
        />,
        ['type="text"', 'aria-pressed="true"', 'aria-label="隐藏密钥"'],
    );
});

Deno.test("UI variants: Button ghost-danger, Switch sm, and DialogFooter bordered", () => {
    assertHtml(<Button variant="ghost-danger">删除</Button>, [
        "button--ghost-danger",
    ]);
    assertHtml(<Switch size="sm" aria-label="紧凑开关" />, ['data-size="sm"']);
    assertHtml(<DialogFooter bordered>操作</DialogFooter>, [
        'data-bordered="true"',
    ]);
});

Deno.test("FormField: renders label, trailing accessory, hint and alert error with messageId", () => {
    assertHtml(
        <FormField
            label="用户名"
            labelFor="u-input"
            labelEnd="3/32"
            hint="字母或数字"
            messageId="u-hint"
        >
            <Input
                id="u-input"
                placeholder="输入用户名"
                aria-describedby="u-hint"
            />
        </FormField>,
        ['for="u-input"', "3/32", 'id="u-hint"'],
        ['role="alert"'],
    );
    assertHtml(
        <FormField
            label="密码"
            labelFor="p-input"
            error="密码过短"
            messageId="p-err"
        >
            <Input
                id="p-input"
                placeholder="输入密码"
                aria-invalid="true"
                aria-describedby="p-err"
            />
        </FormField>,
        ['role="alert"', 'data-tone="danger"', "密码过短"],
    );
});

Deno.test("EmptyState: renders illustration for default/compact and hides it for inline", () => {
    assertHtml(
        <EmptyState illustration="empty-documents" title="暂无文档" />,
        [
            "empty-state__illustration",
            'data-illustration="empty-documents"',
            'data-size="md"',
        ],
    );
    assertHtml(
        <EmptyState
            density="compact"
            illustration="empty-apps"
            title="还没有应用"
        />,
        ["empty-state__illustration", 'data-size="sm"'],
    );
    assertHtml(
        <EmptyState
            density="compact"
            illustration="empty-apps"
            illustrationSize="md"
            title="还没有应用"
        />,
        ['data-size="md"'],
    );
    assertHtml(
        <EmptyState
            density="inline"
            illustration="no-results"
            title="暂无记录"
        />,
        [],
        ["empty-state__illustration"],
    );
    assertHtml(
        <EmptyState
            density="compact"
            illustration="empty-apps"
            illustrationSize="md"
            action={<button type="button">添加应用</button>}
        />,
        ["empty-state__illustration", "添加应用"],
        ["<h2", "<h3"],
    );
});

Deno.test("ThemeCelestialIcon: renders dual-tone hidden svg for all theme ids", () => {
    for (const theme of THEME_IDS) {
        assertHtml(<ThemeCelestialIcon theme={theme} />, [
            'class="theme-celestial-icon"',
            'aria-hidden="true"',
            "var(--accent)",
        ]);
    }
});

Deno.test("ThemeToggle: renders resolved light/dark icon when theme is system", () => {
    const originalMatchMedia = globalThis.matchMedia;
    const systemPath = "M14.95 5.05A7 7 0 0 1 5.05 14.95Z";
    const moonPath = "M11.6 3.1a6.9 6.9 0 1 0 5.3 11.32 5.65 5.65 0 0 1-5.3-11.32Z";
    try {
        for (const prefersDark of [false, true]) {
            globalThis.matchMedia = (() => ({
                matches: prefersDark,
                media: "(prefers-color-scheme: dark)",
                onchange: null,
                addEventListener: () => {},
                removeEventListener: () => {},
                addListener: () => {},
                removeListener: () => {},
                dispatchEvent: () => false,
            })) as unknown as typeof globalThis.matchMedia;

            assertHtml(
                <ThemeToggle value="system" onValueChange={() => {}} />,
                prefersDark
                    ? ['aria-label="切换到浅色"', moonPath]
                    : ['aria-label="切换到深色"', 'r="4.25"'],
                [systemPath],
            );
        }
    } finally {
        globalThis.matchMedia = originalMatchMedia;
    }
});
