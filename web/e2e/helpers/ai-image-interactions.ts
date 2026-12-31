import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import { expect } from "vitest";
import { action, input } from "./ai-conversation.ts";
import { settlePresentation } from "./browser.ts";

export async function interactionRecord(label: string, value: unknown) {
    const dir = process.env.E2E_EVIDENCE_DIR;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, label + "-interaction.json"), JSON.stringify({
        revision: process.env.E2E_CODE_VERSION, timestamp: new Date().toISOString(), value,
    }, null, 2));
}

export async function checkImageControls(page: Page, ready = true) {
    const submit = action(page, "image-submit");
    await submit.waitFor();
    await expect.poll(() => submit.isEnabled()).toBe(ready);
    // Scrolling a locator into view before measuring it would mask a hidden CTA.
    await settlePresentation(page);
    const result = await page.evaluate((ready) => {
        const editors = [...document.querySelectorAll('textarea[data-ask-field]')].filter(el => el.checkVisibility());
        const expected = ["image-prompt", "image-close", "image-submit"];
        if (ready) expected.push("image-model", "image-ratio", "image-count", "image-more");
        const missed = expected.filter(name => {
            const element = document.querySelector(`[data-ask-action="${name}"],[data-ask-field="${name}"]`);
            if (!element?.checkVisibility()) return true;
            const { width, height, x, y } = element.getBoundingClientRect();
            if (!(width && height) || x < -1 || x + width > innerWidth + 1 || y < -1 || y + height > innerHeight + 1) return true;
            return [[0.5, 0.5], [0.25, 0.1], [0.75, 0.9]].some(([dx, dy]) => {
                const hit = document.elementFromPoint(x + width * dx, y + height * dy);
                // Disabled buttons have pointer-events:none. Only their own
                // immediate background may receive the pointer in this state.
                return !element.contains(hit) && (ready || name !== "image-submit" || hit !== element.parentElement);
            });
        });
        return { editors: editors.map(editor => editor.getAttribute("data-ask-field")), missed,
            overflow: document.documentElement.scrollWidth - innerWidth, width: innerWidth };
    }, ready);
    expect(result, JSON.stringify(result)).toMatchObject({ editors: ["image-prompt"], missed: [], overflow: 0 });
}

export function questionSelection(page: Page) {
    return input(page).evaluate((field: HTMLTextAreaElement) => ({
        start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection,
        focused: field === document.activeElement, value: field.value,
    }));
}

export async function transferFiles(page: Page, event: "paste" | "drop", files: {
    name: string; mime: string; bytes?: Buffer; length?: number;
}[]) {
    const payload = files.map(({ bytes, ...details }) => ({ ...details, data: bytes?.toString("base64") }));
    await page.locator('[data-ask-field="image-prompt"]').evaluate((element, { event, payload }) => {
        const data = new DataTransfer();
        for (const file of payload) {
            const bytes = file.data ? Uint8Array.from(atob(file.data), ch => ch.charCodeAt(0)) : new Uint8Array(file.length ?? 0);
            data.items.add(new File([bytes], file.name, { type: file.mime }));
        }
        const options = { bubbles: true, cancelable: true };
        const consumed = !element.dispatchEvent(event === "paste"
            ? new ClipboardEvent(event, { ...options, clipboardData: data })
            : new DragEvent(event, { ...options, dataTransfer: data }));
        if (!consumed) throw new Error(`File ${event} was not handled by the image editor`);
    }, { event, payload });
}
