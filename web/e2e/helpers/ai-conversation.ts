import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { settlePresentation } from "./browser.ts";
import { workspaceManifest } from "./ai-workspace-samples.ts";
import { workspaceInk } from "./ai-workspace-ink.ts";
import type { Page } from "playwright";
import { aiModels } from "../../../src/db/ai-schema.ts";
import { encryptApiKey } from "../../../src/features/ai/crypto.ts";
import { createRandomId } from "../../src/lib/random-id.ts";
import { seedAiSessionUser, type E2eHarness } from "./production-app.ts";

export const action = (page: Page, name: string) =>
    page.locator('[data-ask-action="' + name + '"]');
export const input = (page: Page) => page.locator(".ask-composer__textarea");
export const dialog = (page: Page) => page.getByRole("dialog");
export const viewport = { width: 1440, height: 900 };
export const reply = "receipt-728";
export const fixture = {
    modelId: "mock-model-standard",
    firstWords: "local ",
    lastWords: reply,
};
export async function setup(harness: E2eHarness, origin: string, username: string) {
    const user = await seedAiSessionUser(harness.app, username, {
        plainAppearance: true,
    });
    const cipher = await encryptApiKey("sk-fake");
    await harness.app.store.nativeTransaction((db) => {
        db.prepare(
            "UPDATE ai_providers SET base_url=?,encrypted_api_key=? WHERE id=?",
        ).run(origin + "/v1", cipher, user.providerId);
    });
    return {
        user,
        options: {
            storageState: await harness.sessionOf(user),
            viewport,
            reducedMotion: "reduce" as const,
        },
    };
}
export async function send(page: Page, text: string) {
    await input(page).fill(text);
    await action(page, "send").click();
}
export async function closed(page: Page, trigger: string) {
    await page.keyboard.press("Escape");
    await dialog(page).waitFor({ state: "hidden" });
    await page.waitForFunction(
        (name) =>
            document.activeElement?.getAttribute("data-ask-action") === name,
        trigger,
    );
}
export async function closeContext(page: Page) {
    await closed(page, await page.locator(".ask-range-trigger").count() ? "context" : "settings");
}
export async function shot(page: Page, label: string) {
    const dir = process.env.E2E_EVIDENCE_DIR;
    if (!dir) return;
    const file = join(dir, "conversation-" + label);
    await mkdir(dir, { recursive: true });
    await settlePresentation(page);
    const metrics = await page.evaluate(async () => {
        const root = document.documentElement;
        const box = (el: Element) => {
            const { x, y, width, height } = el.getBoundingClientRect();
            const hit = document.elementFromPoint(x + width / 2, y + height / 2);
            return { x, y, width, height, hit: el.contains(hit) };
        };
        const visible = (el: Element) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight
                && r.left < innerWidth && r.right > 0 && el.checkVisibility({ visibilityProperty: true });
        };
        const images = Array.from(document.images).filter((img) => visible(img) && img.complete && img.naturalWidth);
        await Promise.all(images.map((img) => img.decode()));
        const ui = (el: Element) => el.getAttribute("data-ask-action") ?? el.getAttribute("data-ai-action")
            ?? el.getAttribute("data-ask-field") ?? el.getAttribute("data-window-action") ?? el.localName;
        const window = document.querySelector('[data-window-id="ai"]');
        const thread = document.querySelector(".ask-thread__viewport");
        const messages = Array.from(document.querySelectorAll("[data-message-id]"));
        const anchor = messages.findIndex((el) => visible(el) && box(el).hit);
        return {
            timestamp: new Date().toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            viewport: [innerWidth, innerHeight], deviceScale: devicePixelRatio,
            code: Array.from(document.scripts, (s) => s.src && new URL(s.src).pathname).filter(Boolean),
            frame: window ? box(window) : null,
            appearance: { style: root.dataset.visualStyle ?? "standard", theme: root.dataset.theme,
                contrast: root.dataset.contrast ?? "normal", accent: root.dataset.accent,
                font: getComputedStyle(root).fontSize, coarse: matchMedia("(pointer: coarse)").matches,
                reduced: matchMedia("(prefers-reduced-motion: reduce)").matches },
            focus: document.activeElement ? ui(document.activeElement) : null,
            pageOverflow: root.scrollWidth - root.clientWidth,
            thread: thread && { ...box(thread), top: thread.scrollTop, anchor,
                anchorTop: anchor < 0 ? null : box(messages[anchor]).y },
            controls: Array.from(document.querySelectorAll("[data-ask-action],[data-ai-action],[data-ask-field],[data-window-action],textarea"))
                .filter(visible).map((el) => ({ action: ui(el), ...box(el), disabled: el.matches(':disabled,[aria-disabled="true"]') })),
            live: Array.from(document.querySelectorAll('[role="status"],[role="alert"],[aria-live]'))
                .filter(visible).map((el) => ({ kind: el.getAttribute("role") ?? el.getAttribute("aria-live"), ...box(el) })),
            animations: document.getAnimations().map((a) => ({
                name: a instanceof CSSAnimation ? a.animationName : a.id,
                state: a.playState, duration: a.effect?.getComputedTiming().duration,
            })),
        };
    });
    await writeFile(file + ".json", JSON.stringify({
        label, revision: process.env.E2E_CODE_VERSION, browser: page.context().browser()?.version(),
        samples: workspaceManifest, ink: await workspaceInk(page), ...metrics,
    }, null, 2));
    await page.screenshot({ path: file + ".png", animations: "disabled" });
}

export async function enableImageTarget(harness: E2eHarness, page: Page, providerId: string, model = "local-image-1", editing = false) {
    const target = "picture-" + createRandomId();
    await harness.app.store.run(async (db) => {
        await db
            .insert(aiModels)
            .values({
                id: target,
                providerId: providerId,
                modelId: model,
                displayName: "Local Gallery",
                supportsText: false,
                supportsStreaming: false,
                updatedAt: Date.now(),
            })
            .run();
    });
    const changed = await page.request.patch(
        harness.origin + "/api/ai/models/" + target,
        {
            headers: { Origin: harness.origin },
            data: { supportsImageGeneration: true, supportsImageEditing: editing, imageProtocol: "openai" },
        },
    );
    if (!changed.ok()) throw Error(await changed.text());
    return model;
}
