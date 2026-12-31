import { join } from "node:path";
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
    if (dir)
        await page.screenshot({
            path: join(dir, "conversation-" + label + ".png"),
            animations: "disabled",
        });
}

export async function enableImageTarget(harness: E2eHarness, page: Page, providerId: string) {
    const target = "picture-" + createRandomId();
    const model = "local-image-1";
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
            data: { supportsImageGeneration: true, imageProtocol: "openai" },
        },
    );
    if (!changed.ok()) throw Error(await changed.text());
    return model;
}
