import { expect } from "vitest";
import type { Locator, Page } from "playwright";
import { dialog, shot } from "./ai-conversation.ts";
import { identitySample } from "./ai-workspace-samples.ts";
import { settlePresentation } from "./browser.ts";

// Measure before any Playwright click or focus can scroll the target into view.
export async function visibleAction(control: Locator) {
    await control.waitFor();
    await settlePresentation(control.page(), control);
    const box = await control.evaluate((node) => {
        const { top, left, bottom, right, height, width } = node.getBoundingClientRect();
        const disabled = node.matches(":disabled,[aria-disabled=true]");
        const hit = [[0.5, 0.5], [0.25, 0.15], [0.75, 0.85]].every(([dx, dy]) => {
            const target = document.elementFromPoint(left + width * dx, top + height * dy);
            return node.contains(target) || (disabled && target === node.parentElement);
        });
        return { top, left, width, height, hit, disabled, action: node.getAttribute("data-ai-action") ??
            node.getAttribute("data-ask-action") ?? node.id,
            fits: top >= -1 && bottom <= innerHeight + 1 && left >= -1 && right <= innerWidth + 1,
            overflow: document.documentElement.scrollWidth - innerWidth };
    });
    expect(box).toMatchObject({ fits: true, hit: true, overflow: 0 });
    return box;
}

export async function checkResearchFooter(page: Page, label: string) {
    const submit = page.locator('[data-ask-action="research-submit"]');
    const body = page.locator('[data-ask-research-scroll]');
    const button = await visibleAction(submit);
    const region = await body.evaluate(el => ({
        height: el.clientHeight, content: el.scrollHeight, bottom: el.getBoundingClientRect().bottom,
        overflow: el.scrollWidth - el.clientWidth, clip: getComputedStyle(el).overflowY,
    }));
    expect(region.bottom).toBeLessThanOrEqual(button.top + 1);
    expect(region.overflow).toBeLessThanOrEqual(1);
    expect(region.clip).toBe("auto");
    await shot(page, label);
    await page.locator('[data-ask-action="research-limits"]').press("Enter");
    const minutes = body.locator('[data-ask-field="research-minutes"]');
    await minutes.focus();
    await minutes.scrollIntoViewIfNeeded();
    const last = await visibleAction(minutes);
    expect(last.top + last.height).toBeLessThanOrEqual(region.bottom + 1);
    expect((await visibleAction(submit)).top).toBeCloseTo(button.top, 0);
    if (page.viewportSize()!.width <= 640) {
        expect(region.content).toBeGreaterThan(region.height);
        expect(await body.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
        await shot(page, label + "-end");
    }
    return { button, region, last };
}

export const setting = (page: Page, name: string) => page.locator('[data-ai-action="' + name + '"]');
export const modelRow = (page: Page, id: string) => page.locator('[data-ai-model-id="' + id + '"]');

export async function providerFooter(page: Page, action: string) {
    const warning = page.locator('[data-ai-risk="http"]');
    const submit = setting(page, action);
    const risk = await visibleAction(warning);
    const button = await visibleAction(submit);
    expect((await submit.getAttribute("aria-describedby"))?.split(" ")).toContain(await warning.getAttribute("id"));
    expect(await dialog(page).evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    return { risk, button };
}

export async function configureResearch(page: Page, origin: string, base: string, modelId: string) {
    await page.goto(origin + "/settings/ai");
    await setting(page, "add-provider").click();
    await page.locator("#ai-provider-name").fill(identitySample.provider);
    await page.locator("#ai-provider-base-url").fill(base);
    await page.locator("#ai-api-key").fill("sk-synthetic-research");
    const connection = await providerFooter(page, "fetch-models");
    await shot(page, "research-provider");
    await setting(page, "fetch-models").click();
    const row = page.locator('section[aria-label="' + modelId + '"]');
    await row.waitFor();
    const chat = row.locator('[data-model-choice="chat"]');
    if (await chat.isVisible() && await chat.getAttribute("aria-checked") !== "true") await chat.click();
    const review = await providerFooter(page, "apply-models");
    await shot(page, "research-model-review");
    await setting(page, "apply-models").click();
    await dialog(page).waitFor({ state: "hidden" });
    const modelPk = await modelRow(page, modelId).getAttribute("data-ai-model");
    expect(modelPk).toBeTruthy();
    return { connection, review, modelPk };
}
