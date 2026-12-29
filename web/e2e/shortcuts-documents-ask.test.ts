import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { Page } from "playwright";
import { visitAsk } from "./helpers/ask.ts";
import { documentSeed } from "./helpers/documents.ts";
import { ensureSidebarOpen, openNotesByKeyboard } from "./helpers/library.ts";
import {
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";

const EDITOR_SELECTOR =
    ".document-editor-scroll-area .ProseMirror[contenteditable='true']";

async function pressRepeatedly(page: Page, key: string, times: number) {
    for (let i = 0; i < times; i++) await page.keyboard.press(key);
}

/** Selects the leading text; the editor may remount once after load, so retry until the browser selection matches. */
async function selectLeading(page: Page, length: number, expected: string) {
    const editor = page.locator(EDITOR_SELECTOR);
    let selected = "";
    for (let attempt = 0; attempt < 5; attempt++) {
        await editor.click();
        await page.keyboard.press("Control+Home");
        await pressRepeatedly(page, "Shift+ArrowRight", length);
        // Wait for the render frames before verifying the selection, so any
        // post-focus reset timer or pending flush has settled.
        await page.evaluate(async () => {
            for (let frame = 0; frame < 2; frame++) {
                const { promise, resolve } = Promise.withResolvers<number>();
                requestAnimationFrame(resolve);
                await promise;
            }
        });
        selected = await page.evaluate(() =>
            globalThis.getSelection()?.toString() ?? ""
        );
        if (selected === expected) return;
        await page.waitForFunction(() =>
            document.querySelector(
                    ".document-editor-scroll-area .ProseMirror.ProseMirror-focused",
                ) !== null || document.activeElement === document.body
        );
    }
    throw new Error(
        `selection never became "${expected}", last: "${selected}"`,
    );
}

async function openShortcutDocument(
    page: Page,
    title: string,
    body: string,
) {
    await page.locator("[data-document-id] h4 button")
        .filter({ hasText: title }).first().click();
    const editor = page.locator(EDITOR_SELECTOR).filter({ hasText: body });
    await editor.waitFor({ state: "visible" });
    await editor.click();
    await page.locator(
        ".document-editor-scroll-area .ProseMirror.ProseMirror-focused",
    ).waitFor({ state: "visible" });
    return editor;
}

const FORMAT_SHORTCUTS = [
    {
        step: "documents Control+B formats the selection as bold",
        title: "Shortcut bold",
        body: "Bold text test",
        selected: "Bold text",
        key: "Control+b",
        tag: "strong",
    },
    {
        step: "documents Control+I formats the selection as italic",
        title: "Shortcut italic",
        body: "Italic text test",
        selected: "Italic text",
        key: "Control+i",
        tag: "em",
    },
    {
        step: "documents Control+Shift+X strikes the selection",
        title: "Shortcut strike",
        body: "Strike text test",
        selected: "Strike text",
        key: "Control+Shift+x",
        tag: ":is(s, del)",
    },
] as const;

test("production shortcuts for Documents and Ask (#103)", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using account = await openAuthenticatedPage(harness, {
        plainAppearance: true,
        username: "shortcuts_tester",
        displayName: "Shortcuts Tester",
        withAiFixture: true,
        contextOptions: { viewport: { width: 1440, height: 900 } },
        beforeGoto: async ({ context }) => {
            const api = documentSeed(context, harness.origin);
            for (const { title, body } of [
                { title: "Shortcut link", body: "Check out omp documentation today" },
                ...FORMAT_SHORTCUTS,
                { title: "Shortcut save", body: "Unsaved draft" },
            ]) await api.note({ title, body });
        },
    });
    const { page } = account;
    await openNotesByKeyboard(page);
    await ensureSidebarOpen(page);
    await page.locator('[data-notes-view="recent"]').click();

    await runE2eStep(
        "documents Control+K link shortcut does not steal focus to global search",
        async () => {
            await openShortcutDocument(
                page,
                "Shortcut link",
                "Check out omp documentation today",
            );
            await page.keyboard.press("Control+Home");
            await pressRepeatedly(page, "ArrowRight", 10);
            await pressRepeatedly(page, "Shift+ArrowRight", 17);
            await page.keyboard.press("Control+k");
            const searchFocused = await page.evaluate(
                () => document.activeElement?.closest(".search-form") !== null,
            );
            assertEquals(
                searchFocused,
                false,
                "Global search must not be focused when Control+K triggers",
            );
            const link = page.locator(".editor-link-popover");
            await link.waitFor();
            await page.keyboard.press("Escape");
            await link.waitFor({ state: "hidden" });
        },
    );

    for (const spec of FORMAT_SHORTCUTS) {
        await runE2eStep(spec.step, async () => {
            await openShortcutDocument(
                page,
                spec.title,
                spec.body,
            );
            await selectLeading(page, spec.selected.length, spec.selected);
            await page.keyboard.press(spec.key);
            await page.locator(
                `.document-editor-scroll-area .ProseMirror ${spec.tag}`,
            ).filter({ hasText: spec.selected }).waitFor({ state: "visible" });
        });
    }

    await runE2eStep(
        "documents Control+S saves an edited document",
        async () => {
            await openShortcutDocument(
                page,
                "Shortcut save",
                "Unsaved draft",
            );
            await page.keyboard.press("Control+End");
            await page.keyboard.type(" content to test manual save");
            await page.keyboard.press("Control+s");
            await page.locator('.document-save-status[data-status="saved"]')
                .waitFor({ state: "visible" });
        },
    );

    await runE2eStep(
        "Ask F opens inline conversation search from composer and non-Ask does not register",
        async () => {
            await page.goto(harness.origin);
            await page.locator("main.home").waitFor({ state: "visible" });
            await page.keyboard.press("Control+f");
            assertEquals(
                await page.locator('[role="dialog"]').count(),
                0,
                "Non-Ask page must not open conversation search dialog on Control+F",
            );
            assertEquals(
                await page.locator('.ask-inline-search[data-open="true"]')
                    .count(),
                0,
                "Non-Ask page must not open inline conversation search on Control+F",
            );

            await visitAsk(page, harness.origin);
            const composer = page.locator(".ask-composer__textarea");
            await composer.waitFor({ state: "visible" });
            await composer.focus();
            await page.keyboard.press("Control+f");

            const inlineSearch = page.locator(
                '.ask-inline-search[data-open="true"]',
            );
            await inlineSearch.waitFor({ state: "visible" });
            await inlineSearch.getByRole("searchbox").waitFor({
                state: "visible",
            });
            await page.keyboard.press("Escape");
            await inlineSearch.waitFor({ state: "hidden" });
        },
    );
});
