import { expect, test } from "vitest";
import sharp from "sharp";
import { identitySample, imageSample, seedReading } from "./helpers/ai-workspace-samples.ts";
import { workspacePhotos } from "./helpers/ai-photos.ts";
import { settlePresentation } from "./helpers/browser.ts";
import { dockItem, windowFrame } from "./helpers/dock.ts";
import { interactionRecord, checkImageControls, questionSelection, transferFiles } from "./helpers/ai-image-interactions.ts";
import { readLimits, updateLimits } from "../../src/features/ai/usage-ledger.ts";
import type { TaskSnapshot } from "../../src/shared/ai/tasks.ts";
import { createRandomId } from "../src/lib/random-id.ts";
import {
    action, dialog, enableImageTarget, fixture, input, send, setup, shot,
} from "./helpers/ai-conversation.ts";
import { mockWebSearch, scopedEnv, startFakeAiProvider } from "./helpers/fake-ai.ts";
import { apiRequest, openE2eHarness } from "./helpers/production-app.ts";
import { runE2eStep } from "./helpers/step.ts";

test.each(["history", "temporary", "switch", "existing", "queued-stop", "existing-stop", "adopting", "retry-missing", "new-missing", "temporary-new-missing",
    "arrived-new-missing", "arrived-cancel-missing", "arrived-close-missing", "exiting-close-missing", "arrived-reopen-close-missing",
    "terminal-switch", "terminal-cancel", "adopting-new", "adopting-stay", "adopting-switch", "adopting-cancel", "adopting-reclaimed"])("首张图片排队时模型失效，仅在原会话恢复草稿且不再次派发（%s）", async (mode) => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    let images = 0;
    await using fake = await startFakeAiProvider({
        ...fixture,
        images() {
            images++;
            return new Response(null, { status: 400 });
        },
    });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_picture_recovery");
    const { page } = await harness.newPage(options);
    const model = await enableImageTarget(harness, page, user.providerId);
    const scope = "user:" + user.id;
    await harness.app.store.nativeTransaction((db) => {
        const { limits, revision } = readLimits(db, scope);
        updateLimits(db, scope, { ...limits, maxConcurrent: 1 }, revision);
    });
    const start = harness.origin + "/ask";
    const prompt = "A station in snow 528";
    const description = page.locator('[data-ask-field="image-prompt"]');
    const existing = mode === "existing" || mode === "existing-stop";
    await page.goto(existing ? start + "/" + user.conversationId : start);
    const missing = mode.endsWith("-missing");
    const closing = mode.endsWith("-close-missing");
    const terminalFirst = mode.startsWith("terminal-");
    const adopting = mode.startsWith("adopting");
    const temporary = terminalFirst || closing || adopting || mode === "temporary" || mode === "temporary-new-missing";
    if (temporary) {
        await action(page, "menu").click();
        await action(page, "toggle-history").click();
    }
    let taskId: string;
    const entered = Promise.withResolvers<void>();
    const readRelease = Promise.withResolvers<void>();
    if (adopting) await page.route(/\/api\/ai\/conversations\/[^/?]+(?:\?.*)?$/, async route => {
        if (route.request().method() === "GET") {
            entered.resolve();
            await readRelease.promise;
        }
        await route.continue();
    });
    const release = fake.hold();
    try {
        await apiRequest(page, "/api/ai/tasks", "POST", {
            kind: "chat", requestKey: createRandomId(), payload: { message: "queue-holder" },
        });
        await expect.poll(() => fake.chatBodies.filter((b) => b.stream).length).toBe(1);
        const chip = page.locator(".ask-composer__attachment-chip");
        if (missing) {
            // Hold every source of the terminal snapshot independently of the
            // conversation notification and the user’s leave decision.
            await page.route(/\/api\/ai\/tasks(?:\/[^/?]+(?:\/events)?)?(?:\?.*)?$/, async route => {
                if (route.request().method() === "GET") await readRelease.promise;
                await route.continue();
            });
            await page.route("**/api/ai/tasks/*/cancel", async route => {
                const response = await route.fetch();
                await readRelease.promise;
                await route.fulfill({ response });
            });
            await action(page, "add").click();
            const chooser = page.waitForEvent("filechooser");
            await action(page, "attach").click();
            await (await chooser).setFiles({ name: "lighthouse.txt", mimeType: "text/plain", buffer: Buffer.from("local file") });
            expect(await chip.textContent()).toContain("lighthouse.txt");
        }
        if (mode === "history" || existing || missing) await input(page).fill("Unsent lighthouse question");
        await action(page, "settings").click();
        await action(page, "image-create").click();
        await description.fill(prompt);
        await page.locator('.image-studio-card [data-ask-field="image-model"]').click();
        await page.getByRole("menuitemradio").filter({ hasText: model }).click();
        const submitted = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/ai/tasks" && r.request().method() === "POST");
        await action(page, "image-submit").click();
        const response = await submitted;
        const { data: queued } = await response.json();
        expect(queued.status).toBe("queued");
        expect(queued.conversationId).toBe(existing ? user.conversationId : queued.taskId);
        taskId = queued.taskId;
        expect(response.request().postDataJSON().payload.historyEnabled).toBe(!temporary);
        if (adopting) {
            await entered.promise;
            await description.waitFor({ state: "hidden" });
            const warning = page.getByRole("alertdialog");
            if (mode !== "adopting") {
                const local = mode === "adopting-new" || mode === "adopting-stay" || mode === "adopting-reclaimed";
                const confirm = mode === "adopting-new" || mode === "adopting-switch";
                const other = page.locator('[data-ask-conversation="' + user.conversationId + '"]');
                await (local ? action(page, "new").filter({ visible: true }).first() : other).click();
                await warning.waitFor();
                const loaded = page.waitForResponse(r => new URL(r.url()).pathname === "/api/ai/conversations/" + taskId && r.request().method() === "GET");
                readRelease.resolve();
                expect((await loaded).ok()).toBe(true);
                const batch = page.locator('[data-ask-image-batch="' + taskId + '"]');
                await batch.waitFor({ state: "attached" });
                await settlePresentation(page, warning);
                expect(page.url()).toBe(start);
                if (mode === "adopting-reclaimed") {
                    const lateRead = Promise.withResolvers<void>();
                    await page.route(url => url.pathname === "/api/ai/conversations/" + taskId, async route => {
                        if (route.request().method() === "GET") await lateRead.promise;
                        await route.continue();
                    });
                    const navigations: string[] = [];
                    page.on("framenavigated", frame => {
                        if (frame === page.mainFrame()) navigations.push(new URL(frame.url()).pathname);
                    });
                    try {
                        // A second client stops the queued task while the user is still deciding.
                        await apiRequest(page, "/api/ai/tasks/" + taskId + "/cancel", "POST");
                        await action(page, "stop-image-batch").waitFor({ state: "detached" });
                        await page.keyboard.press("Escape");
                        await description.waitFor();
                        expect(await description.inputValue()).toBe(prompt);
                    } finally {
                        lateRead.resolve();
                    }
                    await settlePresentation(page, description);
                    expect(navigations).not.toContain("/ask/" + taskId);
                    expect(page.url()).toBe(start);
                    expect(await page.locator('[data-ask-state="opening"]').count()).toBe(0);
                    expect(images).toBe(0);
                    await interactionRecord("B-" + mode, { taskId, navigations, images });
                    return;
                }
                if (confirm) await warning.locator("[data-agent-confirm]").click();
                else await page.keyboard.press("Escape");
                await warning.waitFor({ state: "detached" });
                const expected = confirm ? (local ? start : start + "/" + user.conversationId) : start + "/" + taskId;
                await page.waitForURL(expected);
                if (confirm) await batch.waitFor({ state: "detached" });
                else await action(page, "stop-image-batch").waitFor();
                await input(page).fill("After the adoption decision");
                await settlePresentation(page, input(page));
                expect(page.url()).toBe(expected);
                expect(await input(page).inputValue()).toBe("After the adoption decision");
                expect(await page.locator('[data-ask-state="opening"]').count()).toBe(0);
                expect(await action(page, "stop-image-batch").count()).toBe(confirm ? 0 : 1);
                expect(images).toBe(0);
                await interactionRecord("B-" + mode, { taskId, local, confirm, destination: new URL(page.url()).pathname, images });
                return;
            }
            const frame = windowFrame(page, "ai");
            const close = frame.locator('[data-window-action="close"]');
            await close.click();
            await warning.waitFor();
            await shot(page, "temporary-image-adopting");
            await page.keyboard.press("Escape");
            await warning.waitFor({ state: "hidden" });
            expect(await input(page).isVisible()).toBe(true);
            await close.click();
            await warning.locator("[data-agent-confirm]").click();
            await frame.waitFor({ state: "hidden" });
            await page.waitForURL(harness.origin + "/");
            readRelease.resolve();
            await settlePresentation(page, dockItem(page, "ai"));
            expect(page.url()).toBe(harness.origin + "/");
            expect(await frame.locator(".ask-workspace").isVisible()).toBe(false);
            await dockItem(page, "ai").click();
            await page.waitForURL(start);
            await input(page).waitFor();
            await settlePresentation(page);
            expect(page.url()).toBe(start);
            expect(await input(page).inputValue()).toBe("");
            expect(await action(page, "stop-image-batch").count()).toBe(0);
            expect(await description.count()).toBe(0);
            expect(await frame.locator('[data-ask-image-batch="' + taskId + '"]').count()).toBe(0);
            expect(images).toBe(0);
            await interactionRecord("B-adoption-close", { taskId, cancellation: "stayed", confirmation: "closed", images });
            return;
        }
        await page.waitForURL(start + "/" + queued.conversationId);
        const stop = action(page, "stop-image-batch");
        await stop.waitFor();
        expect(await stop.count()).toBe(1);
        expect(await action(page, "stop").count()).toBe(0);
        expect(await page.locator("[data-ask-image-state]").count()).toBe(0);
        if (mode === "history" || existing) expect(await input(page).inputValue()).toBe("Unsent lighthouse question");
        if (terminalFirst) {
            // Keep the temporary conversation mounted while the cancellation
            // receipt arrives between opening and resolving the leave dialog.
            await page.route(url => url.pathname === "/api/ai/conversations/" + taskId, async route => {
                if (route.request().method() === "GET") await readRelease.promise;
                await route.continue();
            });
            const stopping = Promise.withResolvers<void>();
            const submit = Promise.withResolvers<void>();
            const path = "/api/ai/tasks/" + taskId + "/cancel";
            await page.route(url => url.pathname === path, async route => {
                stopping.resolve();
                await submit.promise;
                await route.continue();
            });
            const receipt = page.waitForResponse(r => new URL(r.url()).pathname === path);
            const warning = page.getByRole("alertdialog");
            const other = page.locator('[data-ask-conversation="' + user.conversationId + '"]');
            try {
                await stop.click();
                await stopping.promise;
                await other.click();
                await warning.waitFor();
            } finally {
                submit.resolve();
            }
            expect((await receipt).ok()).toBe(true);
            await stop.waitFor({ state: "detached" });
            await settlePresentation(page, warning);
            expect(page.url()).toBe(start + "/" + taskId);
            const confirm = mode === "terminal-switch";
            if (confirm) {
                await warning.locator("[data-agent-confirm]").click();
                await page.waitForURL(start + "/" + user.conversationId);
                await page.locator('[data-ask-conversation="' + user.conversationId + '"][aria-current="page"]').waitFor();
            } else {
                await page.keyboard.press("Escape");
                await page.waitForURL(start);
                await description.waitFor();
                expect(await description.inputValue()).toBe(prompt);
            }
            readRelease.resolve();
            await warning.waitFor({ state: "detached" });
            await settlePresentation(page);
            expect(page.url()).toBe(confirm ? start + "/" + user.conversationId : start);
            expect(await description.isVisible()).toBe(!confirm);
            expect(images).toBe(0);
            await interactionRecord("B-queued-" + mode, { taskId, confirm, images });
            return;
        }
        if (missing) {
            const missingRead = () => page.waitForResponse(r =>
                new URL(r.url()).pathname === "/api/ai/conversations/" + taskId && r.request().method() === "GET" && r.status() === 404);
            const cancelled = page.waitForResponse(r => new URL(r.url()).pathname === "/api/ai/tasks/" + taskId + "/cancel");
            const first = missingRead();
            await stop.click();
            await first;
            const retry = action(page, "retry-open");
            await retry.waitFor();
            const again = missingRead();
            await retry.click();
            await again;
            expect(page.url()).toBe(start + "/" + taskId);
            const confirmNew = mode !== "retry-missing" && mode !== "arrived-cancel-missing";
            const frame = windowFrame(page, "ai");
            const next = closing ? frame.locator('[data-window-action="close"]')
                : action(page, "new").filter({ visible: true }).first();
            const warning = page.getByRole("alertdialog");
            await next.click();
            await warning.waitFor();
            await page.keyboard.press("Escape");
            await warning.waitFor({ state: "hidden" });
            expect(page.url()).toBe(start + "/" + taskId);
            await retry.waitFor();
            if (confirmNew || mode === "arrived-cancel-missing") {
                await next.click();
                await warning.waitFor();
                if (mode.startsWith("arrived-")) {
                    readRelease.resolve();
                    expect((await cancelled).ok()).toBe(true);
                    await settlePresentation(page, warning);
                    expect(page.url()).toBe(start + "/" + taskId);
                    expect(await warning.isVisible()).toBe(true);
                }
                if (confirmNew) await warning.locator("[data-agent-confirm]").click();
                else await page.keyboard.press("Escape");
                if (closing) {
                    readRelease.resolve();
                    expect((await cancelled).ok()).toBe(true);
                    await page.waitForURL(harness.origin + "/");
                    if (mode === "arrived-reopen-close-missing") {
                        // The URL changes before React removes the window record.
                        // Use the first available activation, without waiting for its exit animation.
                        const reopen = page.locator('[data-dock-id="ai"]:not([data-window-status])');
                        await reopen.click();
                    } else {
                        await frame.waitFor({ state: "hidden" });
                        await settlePresentation(page, dockItem(page, "ai"));
                        expect(page.url()).toBe(harness.origin + "/");
                        await dockItem(page, "ai").click();
                    }
                    await page.waitForURL(start);
                    await input(page).waitFor();
                    await settlePresentation(page);
                    expect(await input(page).inputValue()).toBe("");
                    expect(await description.count()).toBe(0);
                    expect(await chip.count()).toBe(0);
                    expect(images).toBe(0);
                    await interactionRecord("B-queued-" + mode, { taskId, closing, images });
                    return;
                }
                if (confirmNew) {
                    await page.waitForURL(start);
                    await input(page).waitFor();
                    expect(await chip.count()).toBe(0);
                }
            }
            readRelease.resolve();
            expect((await cancelled).ok()).toBe(true);
            await page.waitForURL(start);
            if (!confirmNew) {
                await description.waitFor();
                expect(await description.inputValue()).toBe(prompt);
                expect(await input(page).inputValue()).toBe("Unsent lighthouse question");
                expect(await chip.textContent()).toContain("lighthouse.txt");
            } else {
                await settlePresentation(page);
                expect(await description.count()).toBe(0);
                expect(await chip.count()).toBe(0);
            }
            await warning.waitFor({ state: "detached" });
            expect(await warning.count()).toBe(0);
            expect(images).toBe(0);
            await interactionRecord("B-queued-" + mode, { taskId, confirmNew, images });
            return;
        }
        if (mode === "existing-stop") {
            await stop.click();
            await expect.poll(() => apiRequest<TaskSnapshot>(page, "/api/ai/tasks/" + taskId))
                .toMatchObject({ status: "cancelled", progress: null, attempts: [] });
            const recover = action(page, "recover-image-draft");
            await recover.waitFor();
            expect(await recover.count()).toBe(1);
            await recover.click();
            expect(await description.inputValue()).toBe(prompt);
            expect(await input(page).inputValue()).toBe("Unsent lighthouse question");
            expect(await action(page, "image-submit").isEnabled()).toBe(true);
            expect(images).toBe(0);
            await interactionRecord("B-queued-existing", { taskId, images, recovered: await description.inputValue() });
            return;
        }
        if (mode === "queued-stop") {
            await apiRequest(page, "/api/ai/models/" + user.modelId, "PATCH", { enabled: false });
            await page.reload();
            await stop.waitFor();
            expect(await input(page).count()).toBe(0);
            expect(await stop.count()).toBe(1);
            await shot(page, "image-queue-only");
            await stop.click();
            await expect.poll(() => apiRequest<TaskSnapshot>(page, "/api/ai/tasks/" + taskId)).toMatchObject({ status: "cancelled", attempts: [] });
            expect(images).toBe(0);
            return;
        }
        if (mode === "switch") {
            await page.locator('[data-ask-conversation="' + user.conversationId + '"]').click();
            await page.waitForURL(start + "/" + user.conversationId);
            await page.locator('[data-ask-conversation="' + user.conversationId + '"][aria-current="page"]').waitFor();
        }
        await apiRequest(page, "/api/ai/models/" + response.request().postDataJSON().payload.modelPk, "PATCH", { enabled: false });
    } finally {
        readRelease.resolve();
        release();
    }
    const receipt = () => apiRequest<TaskSnapshot>(page, "/api/ai/tasks/" + taskId);
    await expect.poll(receipt, { timeout: 5000 }).toMatchObject({ status: "failed", conversationId: mode === "existing" ? user.conversationId : null, attempts: [] });
    if (mode === "existing") {
        const recover = action(page, "recover-image-draft");
        await recover.waitFor();
        const row = page.locator('[data-ask-image-batch="' + taskId + '"]');
        expect(await row.textContent()).toContain((await receipt()).reason);
        await shot(page, "image-failed-existing");
        await recover.click();
        expect(await description.inputValue()).toBe(prompt);
        expect(await input(page).inputValue()).toBe("Unsent lighthouse question");
        expect(images).toBe(0);
        return;
    }
    if (mode === "switch") {
        await page.locator('[data-ask-conversation="' + taskId + '"]').waitFor({ state: "detached" });
        expect(page.url()).toBe(start + "/" + user.conversationId);
        expect(await description.count()).toBe(0);
    } else {
        await page.waitForURL(start);
        await description.waitFor();
        expect(await description.inputValue()).toBe(prompt);
        expect(await page.locator('[data-ask-state="opening"]').count()).toBe(0);
        const { reason } = await receipt();
        expect(reason).toBeTruthy();
        const notice = page.locator('[data-ask-notice="image"]').filter({ hasText: reason! });
        await notice.waitFor();
        expect(await description.evaluate(el => el.getAttribute("aria-describedby")?.split(" ")
            .some(id => document.getElementById(id)?.querySelector('[data-ask-notice="image"]')))).toBe(true);
        expect(await page.locator(".ask-generation-status").count()).toBe(0);
        expect(await input(page).isVisible()).toBe(false);
        if (mode === "history") expect(await input(page).inputValue()).toBe("Unsent lighthouse question");
        await checkImageControls(page, false);
        await shot(page, "image-recovered-" + mode);
        await page.keyboard.press("Escape");
        await input(page).waitFor();
        expect(await notice.count()).toBe(0);
        await action(page, "settings").click();
        await action(page, "image-create").click();
        await notice.waitFor();
        expect(await description.inputValue()).toBe(prompt);
        await interactionRecord("A-recovered-" + mode, { reason, images, taskId, prompt: await description.inputValue() });
    }
    expect(images).toBe(0);
});

test("文本模型只建议生图，独立入口和确认入口分别调用所选图片模型，回退后可下载", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    const graphic = await sharp({
        create: { width: 256, height: 192, channels: 3, background: "#287e96" },
    })
        .png()
        .toBuffer();
    const requests: unknown[] = [];
    const proposal = imageSample.prompt;
    const approved = "edit: a train in the snow";
    const direct = "a blue station sign";
    const question = "Suggest a scene. PRIVATE-AB42";
    await using fake = await startFakeAiProvider({
        ...fixture,
        toolCalls: [
            {
                id: "tool-1",
                name: "generate_image",
                arguments: { prompt: proposal, count: 1 },
            },
        ],
        async images(request) {
            requests.push(await request.json());
            return Response.json({
                data: [{ b64_json: graphic.toString("base64") }],
            });
        },
    });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(
        harness,
        fake.origin,
        "ai_picture_flow",
    );
    const { page, context } = await harness.newPage(options);
    const model = await enableImageTarget(harness, page, user.providerId, identitySample.imageId, true);
    const path = harness.origin + "/ask/" + user.conversationId;
    const description = page.locator('[data-ask-field="image-prompt"]');
    const chooseModel = async () => {
        await page.locator('.image-studio-card [data-ask-field="image-model"]').click();
        await page.getByRole("menuitemradio").filter({ hasText: model }).click();
    };
    const images = page.locator(".image-studio-message img");
    const generate = async (prompt: string, index: number) => {
        await description.fill(prompt);
        await chooseModel();
        expect(requests).toHaveLength(index);
        await action(page, "image-submit").click();
        expect(await action(page, "approve-cost").count()).toBe(0);
        await description.waitFor({ state: "hidden" });
        expect(await input(page).isVisible()).toBe(true);
        await images.nth(index).waitFor();
        await images
            .nth(index)
            .evaluate((img: HTMLImageElement) => img.decode());
        expect(requests).toHaveLength(index + 1);
        expect(requests[index]).toMatchObject({ model, prompt });
        expect(requests[index]).not.toHaveProperty("messages");
        expect(JSON.stringify(requests[index])).not.toContain("PRIVATE-AB42");
    };
    await runE2eStep("direct generation does not dispatch a chat", async () => {
        await page.goto(path);
        await page
            .locator(
                '[data-ask-conversation="' +
                    user.conversationId +
                    '"][aria-current="page"]',
            )
            .waitFor();
        await input(page).fill(direct);
        await action(page, "settings").click();
        await action(page, "image-create").click();
        expect(await description.inputValue()).toBe(direct);
        await generate(direct, 0);
        expect(fake.chatBodies).toHaveLength(0);
        expect(await input(page).inputValue()).toBe(direct);
    });
    await runE2eStep(
        "proposal is inert until edited and confirmed",
        async () => {
            fake.release();
            await action(page, "settings").click();
            await page.locator('[data-ask-tool="images"]').click();
            await page.keyboard.press("Escape");
            await send(page, question);
            expect(await action(page, "approve-cost").count()).toBe(0);
            await action(page, "image-review").waitFor();
            expect(
                fake.chatBodies
                    .find((b) => b.stream)
                    ?.tools?.some((t) => t.function.name === "generate_image"),
            ).toBe(true);
            expect(requests).toHaveLength(1);
            await action(page, "image-review").click();
            expect(await description.inputValue()).toBe(proposal);
            await page.locator('[data-ask-field="image-model"]').waitFor();
            {
                for (const size of [{ width: 320, height: 844 }, { width: 390, height: 844 },
                    { width: 640, height: 375 }, options.viewport]) {
                    await page.setViewportSize(size);
                    await checkImageControls(page);
                    await shot(page, size === options.viewport ? "review-proposal" : "review-proposal-" + size.width);
                }
            }
            await action(page, "image-ratio").click();
            await page.locator('[data-ask-size="16:9"][role="menuitemradio"]').click();
            await action(page, "image-count").click();
            await page.locator('[data-ask-count="2"]').click();
            await action(page, "image-more").click();
            await page.locator('button[data-ask-size="9:16"]').waitFor();
            await page.keyboard.press("Escape");
            await page.waitForFunction(() => document.activeElement?.getAttribute("data-ask-action") === "image-more");
            await page.keyboard.press("Escape");
            await description.waitFor({ state: "hidden" });
            await page.waitForFunction(() => document.activeElement?.matches('[data-ask-action="image-review"]'));
            expect(requests).toHaveLength(1);
            await action(page, "image-review").click();
            expect(await action(page, "image-ratio").textContent()).toContain("16:9");
            expect(await action(page, "image-count").textContent()).toContain("2");
            await action(page, "image-count").click();
            await page.locator('[data-ask-count="1"]').click();
            await generate(approved, 1);
            await action(page, "image-review").waitFor({ state: "hidden" });
            expect(requests).toHaveLength(2);
        },
    );
    await runE2eStep(
        "read-only rollback keeps originals accessible",
        async () => {
            using _hold = scopedEnv("AI_ROLLOUT", "*=read");
            await page.reload();
            await action(page, "image-gallery").click();
            const gallery = dialog(page).locator("[data-ask-gallery-image]");
            await gallery.nth(1).waitFor();
            expect(await gallery.count()).toBe(2);
            expect(await action(page, "image-create").count()).toBe(0);
            await gallery.first().click();
            const file = await dialog(page)
                .locator("a[download]")
                .getAttribute("href");
            const response = await context.request.get(
                new URL(file!, harness.origin).href,
            );
            expect(response.status()).toBe(200);
            expect(await response.body()).toEqual(graphic);
            expect(requests).toHaveLength(2);
        },
    );
    await runE2eStep("deleted images never expose chat regeneration", async () => {
        await page.reload();
        const messageId = await images.first().evaluate((el) =>
            el.closest("[data-message-id]")?.getAttribute("data-message-id"),
        );
        expect(messageId).toBeTruthy();
        await images.first().click();
        await action(page, "image-detail-more").click();
        await action(page, "image-remove").click();
        const removed = page.waitForResponse((response) =>
            response.url().endsWith("/remove") && response.request().method() === "POST",
        );
        await action(page, "image-remove-confirm").click();
        expect((await removed).ok()).toBe(true);
        await page.reload();
        const removedReply = page.locator('[data-message-id="' + messageId + '"]');
        expect(await removedReply.textContent()).toContain("图片已删除");
        expect(await removedReply.locator('[data-ask-action="regenerate"]').count()).toBe(0);
        await action(page, "regenerate").first().waitFor({ state: "attached" });
        expect(requests).toHaveLength(2);
    });
    await runE2eStep("image-only workspace preserves local editing draft across model settings", async () => {
        const disabled = await context.request.patch(harness.origin + "/api/ai/models/" + user.modelId, {
            headers: { Origin: harness.origin }, data: { enabled: false },
        });
        if (!disabled.ok()) throw Error(await disabled.text());
        await page.goto(harness.origin + "/ask");
        await action(page, "image-create").click();
        await description.fill("keep the station sign");
        const card = page.locator(".image-studio-card");
        await action(page, "image-reference").click();
        const file = card.locator('input[type="file"]');
        await file.setInputFiles({ name: "station.png", mimeType: "image/png", buffer: graphic });
        const proof = card.locator(".image-studio-proof");
        await proof.evaluate((img: HTMLImageElement) => img.decode());
        await page.locator('[data-ask-field="image-model"]').click();
        await action(page, "manage-image-models").click();
        await page.locator(".ask-model-settings .ai-settings-root").waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".ask-model-settings").waitFor({ state: "hidden" });
        expect(await description.inputValue()).toBe("keep the station sign");
        await card.getByText("station.png", { exact: true }).waitFor();
        await proof.evaluate((img: HTMLImageElement) => img.decode());
        expect(requests).toHaveLength(2);
    });
});



test.each(["edit", "generate", "proposal"])("路径 A：原稿、参考图和建议丢回执后只按原请求核实（%s）", async mode => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const [photo, output] = await workspacePhotos();
    const picture = { name: "coast-local.jpg", mime: photo.mimeType, bytes: photo.bytes };
    const promptText = imageSample.prompt;
    const upstream: Array<{ model: string; prompt: string; image?: number; size?: string; keys: string[] }> = [];
    await using fake = await startFakeAiProvider({
        ...fixture,
        toolCalls: mode === "proposal" ? [{ id: "offer-1", name: "generate_image", arguments: { prompt: promptText, count: 1 } }] : undefined,
        async images(request) {
            if (request.url.endsWith("/edits")) {
                const form = await request.formData();
                upstream.push({ model: String(form.get("model")), prompt: String(form.get("prompt")),
                    image: (form.get("image") as Blob).size, size: String(form.get("size")), keys: [...form.keys()] });
            } else {
                const body = await request.json() as { model: string; prompt: string; size: string };
                upstream.push({ ...body, keys: Object.keys(body) });
            }
            return Response.json({ data: [{ b64_json: output.bytes.toString("base64") }] });
        },
    });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_image_intent");
    const { page } = await harness.newPage(options);
    const model = await enableImageTarget(harness, page, user.providerId, identitySample.imageId, true);
    await seedReading(harness, user);
    const fresh = mode === "generate";
    const destination = harness.origin + "/ask" + (fresh ? "" : "/" + user.conversationId);
    const field = input(page);
    const prompt = page.locator('[data-ask-field="image-prompt"]');
    const proof = page.locator(".image-studio-proof");
    const verify = action(page, "image-verify-intent");
    const create = async () => {
        await action(page, "settings").click();
        await action(page, "image-create").click();
        await prompt.waitFor();
    };
    const uploads: { conversationId: string; sourceId: string }[] = [];
    const submits: Array<{ requestKey: string; payload: Record<string, unknown> }> = [];
    const receipts: TaskSnapshot[] = [];
    let uploadAttempts = 0;
    await page.goto(destination);
    if (mode === "proposal") {
        await action(page, "settings").click();
        await page.locator('[data-ask-tool="images"]').click();
        await page.keyboard.press("Escape");
        await send(page, "Describe the lighthouse. CHAT-PRIVATE-417");
        await action(page, "image-confirm").waitFor();
    }
    const original = "CHAT-PRIVATE-417: inspect the coastline ";
    await field.fill(original);
    const note = await apiRequest<{ displayTitle: string }>(page, "/api/documents", "POST", {
        title: "Coast reference 417", body: "Text must not enter any image request",
    });
    await field.pressSequentially("@");
    await page.locator(".note-mention-popover__item").filter({ hasText: note.displayTitle }).click();
    const tray = page.locator(".ask-composer__context-tray");
    await tray.filter({ hasText: note.displayTitle }).waitFor();
    await action(page, "add").click();
    const chooser = page.waitForEvent("filechooser");
    await action(page, "attach").click();
    await (await chooser).setFiles({ name: "private-417.txt", mimeType: "text/plain", buffer: Buffer.from("CHAT-PRIVATE-417") });
    await tray.filter({ hasText: "private-417.txt" }).waitFor();
    await field.focus();
    await field.press("End");
    await field.press("Shift+ArrowLeft");
    await field.press("Shift+ArrowLeft");
    const selection = await questionSelection(page);
    expect(selection.value).toBe(original);
    expect(selection.end - selection.start).toBe(2);
    const anchor = page.locator('[data-message-id="' + user.assistantMessageId + '"] h3').nth(2);
    const relative = () => anchor.evaluate((el) => el.getBoundingClientRect().top -
        el.closest('[data-ask-region="messages"]')!.getBoundingClientRect().top);
    if (mode === "edit") await anchor.scrollIntoViewIfNeeded();
    await settlePresentation(page);
    const positions = mode === "edit" ? [await relative()] : [];
    await page.route(url => url.pathname === "/api/ai/images/references", async route => {
        if (route.request().method() !== "POST") return route.continue();
        if (!uploadAttempts++) return route.abort("internetdisconnected");
        const response = await route.fetch();
        if (response.ok()) uploads.push((await response.json()).data);
        await route.fulfill({ response });
    });
    await page.route(url => url.pathname === "/api/ai/tasks", async route => {
        if (route.request().method() !== "POST") return route.continue();
        submits.push(route.request().postDataJSON());
        const response = await route.fetch();
        if (response.ok()) receipts.push((await response.json()).data);
        if (submits.length === 1 && response.ok()) return route.abort("connectionreset");
        await route.fulfill({ response });
    });
    if (mode === "proposal") {
        await action(page, "image-confirm").click();
    } else {
        await create();
        expect(await prompt.inputValue()).toBe(original);
        await prompt.fill(promptText);
        await checkImageControls(page);
        if (mode === "edit") {
            positions.push(await relative());
            await transferFiles(page, "paste", [picture]);
            await proof.evaluate((element: HTMLImageElement) => element.decode());
            const url = await proof.getAttribute("src");
            expect(url).toMatch(/^blob:/);
            for (const invalid of [[picture, picture], [{ name: "empty.jpg", mime: "image/jpeg" }],
                [{ name: "notes.txt", mime: "text/plain", length: 20 }],
                [{ name: "large.jpg", mime: "image/jpeg", length: 8 * 1024 * 1024 + 1 }]]) {
                await transferFiles(page, "drop", invalid);
                await page.locator('.image-studio-card [role="alert"]').waitFor();
                expect(await proof.getAttribute("src")).toBe(url);
                expect(await prompt.inputValue()).toBe(promptText);
            }
            await transferFiles(page, "drop", [picture]);
            await proof.evaluate((element: HTMLImageElement) => element.decode());
            expect(await proof.getAttribute("src")).not.toBe(url);
            expect(uploadAttempts).toBe(0);
            await action(page, "image-ratio").click();
            await page.locator('[data-ask-size="16:9"][role="menuitemradio"]').click();
            await prompt.focus();
            await prompt.press("End");
            await prompt.press("Shift+ArrowLeft");
            await shot(page, "intent-local-edit");
            await page.keyboard.press("Escape");
            await field.waitFor();
            expect(await questionSelection(page)).toEqual(selection);
            expect(await tray.innerText()).toContain("private-417.txt");
            expect(await tray.innerText()).toContain(note.displayTitle);
            positions.push(await relative());
            expect(positions.every(y => Math.abs(y - positions[0]) <= 2), JSON.stringify(positions)).toBe(true);
            await shot(page, "intent-chat-return");
            await create();
            expect(await prompt.inputValue()).toBe(promptText);
            expect(await prompt.evaluate((field: HTMLTextAreaElement) => field.selectionEnd - field.selectionStart)).toBe(1);
            expect(await action(page, "image-ratio").textContent()).toContain("16:9");
            await proof.evaluate((element: HTMLImageElement) => element.decode());
            await action(page, "image-submit").click();
            await page.locator('.image-studio-card [role="alert"]').waitFor();
            expect(uploadAttempts).toBe(1);
            expect(submits).toHaveLength(0);
            expect(await proof.isVisible()).toBe(true);
            await shot(page, "intent-upload-offline");
        }
        await action(page, "image-submit").click();
    }
    await verify.waitFor();
    expect(receipts).toHaveLength(1);
    const first = receipts[0];
    const receipt = () => apiRequest<TaskSnapshot>(page, "/api/ai/tasks/" + first.taskId);
    await expect.poll(receipt, { timeout: 5000 }).toMatchObject({ status: "succeeded" });
    expect(upstream).toHaveLength(1);
    expect(upstream[0]).toMatchObject({ model, prompt: promptText });
    expect(submits[0].requestKey).toBeTruthy();
    expect(submits[0].payload).toMatchObject({ prompt: promptText, edit: mode === "edit", count: 1 });
    for (const forbidden of ["attachments", "messages", "references", "context", "background", "tools"]) {
        expect(submits[0].payload).not.toHaveProperty(forbidden);
        expect(upstream[0].keys).not.toContain(forbidden);
    }
    expect(JSON.stringify(submits)).not.toContain("CHAT-PRIVATE-417");
    expect(uploads).toHaveLength(mode === "edit" ? 1 : 0);
    if (mode === "edit") {
        expect(upstream[0].image).toBeGreaterThan(0);
        expect(upstream[0].size).toBe("1536x1024");
        expect(submits[0].payload.sourceId).toBe(uploads[0].sourceId);
    }
    await shot(page, "intent-" + mode + "-missing");
    await page.keyboard.press("Escape");
    await field.waitFor();
    await create();
    await verify.waitFor();
    await prompt.fill("New description after the first intent");
    expect(await action(page, "image-submit").count()).toBe(0);
    expect(submits).toHaveLength(1);
    await verify.click();
    await expect.poll(() => receipts.length).toBe(2);
    await verify.waitFor({ state: "hidden" });
    await page.waitForURL(harness.origin + "/ask/" + first.conversationId);
    expect(submits).toEqual([submits[0], submits[0]]);
    expect(receipts[1].taskId).toBe(first.taskId);
    expect(uploads).toHaveLength(mode === "edit" ? 1 : 0);
    expect(await field.inputValue()).toBe(original);
    expect(await prompt.inputValue()).toBe("New description after the first intent");
    await shot(page, "intent-" + mode + "-resolved");
    await action(page, "image-discard").click();
    await dialog(page).locator("[data-agent-confirm]").click();
    await field.waitFor();
    await tray.filter({ hasText: "private-417.txt" }).waitFor();
    await tray.filter({ hasText: note.displayTitle }).waitFor();
    expect(await field.inputValue()).toBe(original);
    expect(await proof.count()).toBe(0);
    const final = await receipt();
    expect(final.attempts.map(attempt => attempt.status)).toEqual(["settled"]);
    expect(upstream).toHaveLength(1);
    await interactionRecord("A-" + mode, { taskId: first.taskId, attempts: final.attempts.map(item => item.status),
        uploads: uploads.length, uploadAttempts, upstreamCalls: upstream.length, positions, selection: [selection.start, selection.end],
        submissions: submits.length, sameKey: submits[0].requestKey === submits[1].requestKey,
        samePayload: JSON.stringify(submits[0].payload) === JSON.stringify(submits[1].payload),
        sameTask: first.taskId === receipts[1].taskId, isolatedFields: upstream[0].keys });
});



test("图片另存上传中退出，清理失败可就近重试且不写入正文", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const [photo] = await workspacePhotos();
    await using fake = await startFakeAiProvider({ ...fixture,
        images: () => Response.json({ data: [{ b64_json: photo.bytes.toString("base64") }] }),
    });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_insert_exit");
    const { page } = await harness.newPage(options);
    await enableImageTarget(harness, page, user.providerId);
    await page.goto(harness.origin + "/ask/" + user.conversationId);
    const title = "Coast survey 923";
    const original = "unchanged-station-542";
    const doc = await apiRequest<{ id: string }>(page, "/api/documents", "POST", { title, body: original });
    const path = "/api/documents/" + doc.id;
    const assets = path + "/assets";
    const uploaded = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const ops: string[] = [];
    await page.route("**" + assets + "**", async route => {
        const req = route.request();
        if (req.method() === "POST") {
            ops.push("upload");
            const response = await route.fetch();
            expect(response.ok()).toBe(true);
            uploaded.resolve();
            await release.promise;
            return route.fulfill({ response });
        }
        if (req.method() === "DELETE") {
            ops.push(new URL(req.url()).pathname);
            if (ops.length === 2) return route.abort("connectionreset");
        }
        await route.continue();
    });
    try {
        await action(page, "settings").click();
        await action(page, "image-create").click();
        await page.locator('[data-ask-field="image-prompt"]').fill("Station photo 214");
        await action(page, "image-submit").click();
        await page.locator('[data-ask-image-state="saved"] img').click();
        await action(page, "image-detail-more").click();
        await action(page, "image-save-document").click();
        await page.locator('[data-ask-field="image-save-destination"]').click();
        await page.getByRole("option").filter({ hasText: title }).click();
        await action(page, "image-save-copy").click();
        await uploaded.promise;
        await page.keyboard.press("Escape");
        const download = action(page, "image-download");
        await download.waitFor();
        expect(await download.evaluate(el => el.matches("a[download]") && !!(el.getAttribute("aria-label") || el.textContent?.trim()))).toBe(true);
        await page.keyboard.press("Escape");
        await dialog(page).waitFor({ state: "hidden" });
        release.resolve();
        const retry = action(page, "retry-image-cleanup");
        await retry.waitFor();
        const pending = await apiRequest<{ items: { assetId: string }[] }>(page, assets);
        expect(pending.items).toHaveLength(1);
        const attachment = assets + "/" + pending.items[0].assetId;
        expect(ops).toEqual(["upload", attachment]);
        await shot(page, "image-cleanup-failed");
        await retry.click();
        await retry.waitFor({ state: "hidden" });
        expect(ops).toEqual(["upload", attachment, attachment]);
        expect((await apiRequest<{ items: unknown[] }>(page, assets)).items).toEqual([]);
        expect((await apiRequest<{ body: string }>(page, path)).body).toBe(original);
        expect(await page.locator('[data-ask-image-state="saved"] img').isVisible()).toBe(true);
        await interactionRecord("E-cleanup", { ops, remaining: 0, body: original });
    } finally { release.resolve(); }
});

test("在 A 暂存本地原图，删除并撤销 B 不切换当前对话或带走参考图", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const [photo] = await workspacePhotos();
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_other_undo");
    const { page } = await harness.newPage(options);
    await seedReading(harness, user);
    await enableImageTarget(harness, page, user.providerId, identitySample.imageId, true);
    const original = harness.origin + "/ask/" + user.conversationId;
    await page.goto(original);
    const prompt = page.locator('[data-ask-field="image-prompt"]');
    const open = async () => {
        await action(page, "settings").click();
        await action(page, "image-create").click();
    };
    const uploads: string[] = [];
    page.on("request", r => {
        if (r.method() === "POST" && /\/(tasks|images\/references)$/.test(r.url())) uploads.push(new URL(r.url()).pathname);
    });
    await open();
    await prompt.fill("private image draft 721");
    await transferFiles(page, "paste", [{ name: "original.jpg", mime: photo.mimeType, bytes: photo.bytes }]);
    const proof = page.locator('img[src^="blob:"]');
    await proof.evaluate((img: HTMLImageElement) => img.decode());
    const blob = await proof.getAttribute("src");
    await page.keyboard.press("Escape");
    await input(page).waitFor();
    const other = page.locator('[data-ask-conversation="coast-previous"]');
    await other.click({ button: "right" });
    await action(page, "delete-history").click();
    await other.waitFor({ state: "detached" });
    await page.locator('[data-toast-action="undo"]').click();
    await other.waitFor();
    await settlePresentation(page);
    expect(page.url()).toBe(original);
    expect(await page.locator('[data-ask-conversation="' + user.conversationId + '"]').getAttribute("aria-current")).toBe("page");
    await open();
    expect(await prompt.inputValue()).toBe("private image draft 721");
    expect(await proof.getAttribute("src")).toBe(blob);
    expect(uploads).toEqual([]);
    await interactionRecord("A-undo-other", { original: user.conversationId, files: await proof.count(), uploads });
});

test("路径 A：刷新只提示重选本地参考图，不恢复文件、描述或重发未决请求", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const [photo] = await workspacePhotos();
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_image_reload");
    const { page } = await harness.newPage(options);
    await enableImageTarget(harness, page, user.providerId, identitySample.imageId, true);
    await page.goto(harness.origin + "/ask/" + user.conversationId);
    const prompt = page.locator('[data-ask-field="image-prompt"]');
    const picture = { name: "coast-local.jpg", mime: photo.mimeType, bytes: photo.bytes };
    let posts = 0;
    await page.route(url => url.pathname === "/api/ai/tasks", route => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        return route.abort("internetdisconnected");
    });
    await action(page, "settings").click();
    await action(page, "image-create").click();
    await prompt.fill("reload-file-417");
    await transferFiles(page, "drop", [picture]);
    await action(page, "image-submit").click();
    await action(page, "image-verify-intent").waitFor();
    await page.keyboard.press("Escape");
    await input(page).waitFor();
    await page.reload();
    await action(page, "image-new-intent").waitFor();
    expect(await prompt.inputValue()).toBe("");
    expect(await page.locator(".image-studio-proof").count()).toBe(0);
    expect(await page.locator('.image-studio-card [role="alert"]').count()).toBeGreaterThanOrEqual(2);
    expect(await page.evaluate(() => [JSON.stringify(sessionStorage), JSON.stringify(localStorage),
        JSON.stringify(history.state), location.href].some(s => /coast-local.jpg|reload-file-417/.test(s)))).toBe(false);
    await shot(page, "intent-reload");
    await action(page, "image-new-intent").click();
    await prompt.fill("new confirmed operation required");
    expect(await action(page, "image-submit").isDisabled()).toBe(true);
    await transferFiles(page, "paste", [picture]);
    await checkImageControls(page);
    expect(posts).toBe(1);
});

test.each(["cancel", "partial", "revoke", "triple", "four"])("路径 B：逐格证据与唯一批次控制（%s）", async mode => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const photos = await workspacePhotos();
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const requests: Array<{ prompt: string; size: string; model: string }> = [];
    const multiple = mode === "triple" || mode === "four";
    const count = mode === "triple" ? 3 : mode === "four" ? 4 : 2;
    const toolCalls = [{ id: "two-coastal-views", name: "generate_image", arguments: imageSample }];
    await using fake = await startFakeAiProvider({
        ...fixture, toolCalls,
        async images(request) {
            const index = requests.push(await request.json() as typeof requests[number]) - 1;
            if (index === 0) await first.promise;
            if (index === 1) await second.promise;
            if (mode === "partial" && index === 1) return new Response(null, { status: 400 });
            return Response.json({ data: [{ b64_json: photos[index].bytes.toString("base64") }] });
        },
    });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_two_images");
    if (mode === "triple") await seedReading(harness, user);
    const { page } = await harness.newPage({ ...options, viewport: { width: mode === "four" ? 320 : 390, height: 844 } });
    const model = await enableImageTarget(harness, page, user.providerId, identitySample.imageId);
    const cancelled: string[] = [];
    const restricted: string[] = [];
    page.on("request", req => {
        const path = new URL(req.url()).pathname;
        if (path.endsWith("/cancel")) cancelled.push(path);
        if (path.endsWith("/control")) restricted.push(path);
    });
    const stop = action(page, "stop-image-batch");
    const cell = (position: number, state: string) => page.locator('[data-ask-position="' + position + '"][data-ask-image-state="' + state + '"]');
    const records: unknown[] = [];
    try {
        await page.goto(harness.origin + "/ask/" + user.conversationId);
        if (!multiple) {
            await action(page, "settings").click();
            await page.locator('[data-ask-tool="images"]').click();
            await page.keyboard.press("Escape");
            await send(page, "Coastal wallpapers for a phone and desktop");
            await action(page, "image-confirm").waitFor();
            if (mode === "cancel") {
                toolCalls.length = 0;
                await action(page, "send").waitFor();
                const streams = () => fake.chatBodies.filter(b => b.stream).length;
                const initialStreams = streams();
                await send(page, "A later ordinary turn before accepting the first suggestion");
                await expect.poll(streams).toBe(initialStreams + 1);
                await action(page, "send").waitFor();
                await action(page, "image-confirm").waitFor();
            }
        }
        const question = "未发送：海岸线的巡检间隔？";
        await input(page).fill(question);
        if (multiple) {
            await action(page, "settings").click();
            await action(page, "image-create").click();
            await page.locator('[data-ask-field="image-prompt"]').fill(imageSample.prompt);
            await action(page, "image-ratio").click();
            await page.locator(mode === "four" ? '[data-ask-size="1:1"]' : '[data-ask-size="auto"]').click();
            await action(page, "image-count").click();
            await page.locator('[data-ask-count="' + count + '"]').click();
            await checkImageControls(page);
        }
        const response = page.waitForResponse(res => new URL(res.url()).pathname === "/api/ai/tasks" && res.request().method() === "POST");
        await action(page, multiple ? "image-submit" : "image-confirm").click();
        const task: TaskSnapshot = (await (await response).json()).data;
        const path = "/api/ai/tasks/" + task.taskId;
        const batch = page.locator('[data-ask-image-batch="' + task.taskId + '"]');
        // Read the backend receipt independently of the revoked UI route.
        async function receipt(): Promise<TaskSnapshot> {
            const response = await page.request.get(harness.origin + path);
            expect(response.ok()).toBe(true);
            return (await response.json()).data;
        }
        async function record(stage: string, expectedStops: number) {
            await settlePresentation(page);
            const labels = await page.locator("[data-ask-image-state]").evaluateAll(slots => slots.map(slot => ({
                position: slot.getAttribute("data-ask-position"), state: slot.getAttribute("data-ask-image-state"),
            })));
            const stops = await stop.count();
            const live = await batch.locator('[role="status"],[role="alert"]').count();
            expect(stops).toBe(expectedStops);
            expect(await action(page, "stop").count()).toBe(0);
            expect(await page.locator('[data-ask-image-state] [role="status"]').count()).toBe(0);
            expect(await page.locator('.ask-thread__live-status').innerText()).toBe("");
            if (expectedStops) expect(live).toBe(1);
            expect(await input(page).inputValue()).toBe(question);
            const visible = await page.locator("[data-ask-image-state]").evaluateAll(items => items.map(item => {
                const rect = item.getBoundingClientRect();
                const bounds = item.closest(".ask-thread__viewport")!.getBoundingClientRect();
                return { top: Math.round(rect.top - bounds.top), below: Math.round(bounds.bottom - rect.bottom),
                    hit: item.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)) };
            }));
            if (stage === "first") expect(visible, JSON.stringify(visible)).toSatisfy(
                (slots: typeof visible) => slots.every(slot => slot.hit && slot.top >= -1 && slot.below >= 0));
            records.push({ stage, labels, stops, live, visible, upstreamCalls: requests.length, cancelled: cancelled.length });
            await shot(page, "batch-" + mode + "-" + stage);
        }
        await cell(1, "generating").waitFor();
        await cell(count, "waiting").waitFor();
        expect(requests).toHaveLength(1);
        expect(await page.locator("[data-ask-image-state]").count()).toBe(count);
        await record("first", 1);
        const reading = page.locator('[data-message-id="' + user.assistantMessageId + '"] h3').last();
        const measured: { stage: string; top: number; bottomGap: number }[] = [];
        async function locate(stage: string) {
            if (mode !== "triple") return;
            await settlePresentation(page);
            const point = await reading.evaluate(el => {
                const root = el.closest('[data-ask-region="messages"]')!;
                return { top: el.getBoundingClientRect().top - root.getBoundingClientRect().top,
                    bottomGap: root.scrollHeight - root.clientHeight - root.scrollTop };
            });
            expect(point.bottomGap).toBeGreaterThan(100);
            expect(point.top).toBeGreaterThanOrEqual(-1);
            if (measured.length) expect(Math.abs(point.top - measured[0].top), JSON.stringify({ measured, stage, point })).toBeLessThanOrEqual(2);
            measured.push({ stage, ...point });
        }
        if (mode === "triple") {
            await reading.scrollIntoViewIfNeeded();
            await locate("before");
        }
        // Ordinary conversation notifications must not erase active controls
        // while a task list response is delayed. Reconnect is tested separately.
        const holdList = Promise.withResolvers<void>();
        if (mode === "partial") await page.route(url => url.pathname === "/api/ai/tasks", async route => {
            if (route.request().method() === "GET") await holdList.promise;
            await route.continue();
        });
        first.resolve();
        await cell(1, "saved").locator("img").evaluate((img: HTMLImageElement) => img.decode());
        try {
            await cell(2, "generating").waitFor();
            await record("second", 1);
        } finally {
            holdList.resolve();
        }
        await locate("decoded");
        expect(requests).toHaveLength(2);
        if (!multiple) expect(requests).toMatchObject([
            { model, prompt: imageSample.items[0].prompt, size: "1536x1024" },
            { model, prompt: imageSample.items[1].prompt, size: "1024x1536" },
        ]);
        if (mode === "revoke") {
            // Exercise native EventSource.onerror, then deny its id-specific read.
            // The conversation remains readable but cannot reauthorize this task.
            const disconnect = Promise.withResolvers<void>();
            await page.route(url => url.pathname === path + "/events", async route => {
                await disconnect.promise;
                await route.abort("connectionreset");
            });
            await page.route(url => url.pathname === path, route => route.fulfill({
                status: 404, json: { status: false, message: "Not found" },
            }));
            const listening = page.waitForRequest(req => new URL(req.url()).pathname === path + "/events");
            await page.reload();
            await listening;
            await stop.waitFor();
            await cell(1, "saved").locator("img").click();
            await dialog(page).locator("a[download]").waitFor();
            const denied = page.waitForResponse(res => new URL(res.url()).pathname === path && res.status() === 404);
            disconnect.resolve();
            await cell(2, "syncing").waitFor();
            await denied;
            await dialog(page).waitFor({ state: "hidden" });
            await batch.waitFor({ state: "detached" });
            second.resolve();
            await expect.poll(receipt, { timeout: 5000 }).toMatchObject({ status: "succeeded" });
            await settlePresentation(page);
            expect(await page.locator("[data-ask-image-state]").count()).toBe(0);
            expect(await action(page, "image-confirm").count()).toBe(0);
            expect(await action(page, "image-review").count()).toBe(0);
            expect(restricted).toEqual([]);
            expect(cancelled).toEqual([]);
            await record("revoked", 0);
        } else if (mode === "cancel") {
            const confirmation = page.waitForResponse(res => new URL(res.url()).pathname === path + "/cancel");
            await stop.click();
            expect((await confirmation).ok()).toBe(true);
            second.resolve();
            await expect.poll(receipt, { timeout: 5000 }).toMatchObject({ status: "cancelled", attempts: [{ status: "settled" }, { status: "unknown" }] });
            await cell(2, "unknown").waitFor();
            await record("cancelled", 0);
            await page.reload();
            const check = action(page, "verify-image-batch");
            await check.waitFor();
            expect(await check.count()).toBe(1);
            const verified = page.waitForResponse(res => new URL(res.url()).pathname === path && res.request().method() === "GET");
            await check.click();
            expect((await verified).ok()).toBe(true);
            await cell(2, "unknown").waitFor();
            await cell(1, "saved").locator("img").evaluate((img: HTMLImageElement) => img.decode());
            expect(await action(page, "image-retry").count()).toBe(0);
            expect(await action(page, "image-reedit").count()).toBe(0);
            expect(await action(page, "image-confirm").count()).toBe(0);
            expect(await action(page, "image-review").count()).toBe(0);
            expect(cancelled).toEqual([path + "/cancel"]);
            await record("verified", 0);
            async function verifyDetail(entry: string) {
                await action(page, "image-download").waitFor();
                await action(page, "image-detail-more").click();
                await action(page, "image-remove").waitFor();
                expect(await action(page, "image-regenerate").count()).toBe(0);
                expect(await action(page, "image-reuse-prompt").count()).toBe(0);
                await shot(page, "batch-unknown-" + entry);
                await page.keyboard.press("Escape");
                await action(page, "image-remove").waitFor({ state: "hidden" });
                await page.keyboard.press("Escape");
                if (entry === "gallery") {
                    await page.locator('[data-ask-gallery="grid"]').waitFor();
                    await action(page, "image-back").waitFor({ state: "hidden" });
                    await page.keyboard.press("Escape");
                }
                await dialog(page).waitFor({ state: "hidden" });
            }
            await cell(1, "saved").locator("img").click();
            await verifyDetail("message");
            await action(page, "history").first().click();
            await page.locator('[data-ask-drawer] [data-ask-action="image-gallery"]').click();
            await page.locator("[data-ask-gallery-image]").first().click();
            await verifyDetail("gallery");
        } else {
            second.resolve();
            await expect.poll(receipt, { timeout: 5000 }).toMatchObject({ status: multiple ? "succeeded" : "partial" });
            if (multiple) {
                await cell(count, "saved").waitFor();
                const images = page.locator('[data-ask-image-state="saved"] img');
                await images.evaluateAll(async (items: HTMLImageElement[]) => {
                    await Promise.all(items.map(img => img.decode()));
                });
                expect(await images.evaluateAll(items => items.map(item => getComputedStyle(item).objectFit))).toEqual(Array(count).fill("contain"));
                await record("saved", 0);
                if (mode === "triple") {
                    await locate("completed");
                    const file = new URL((await images.first().getAttribute("src"))!, harness.origin);
                    const root = file.pathname.slice(0, file.pathname.lastIndexOf("/"));
                    const impact = await apiRequest<{ children: number; copies: number }>(page, root + "/impact");
                    await apiRequest(page, root + "/remove", "POST", { ...impact, confirmed: true });
                    await cell(1, "saved").waitFor({ state: "detached" });
                    expect(await cell(2, "saved").count()).toBe(1);
                    expect(await cell(3, "saved").count()).toBe(1);
                    await locate("removed");
                    await shot(page, "batch-triple-removed");
                    await action(page, "jump-latest").click();
                    await expect.poll(() => page.locator('[data-ask-region="messages"]').evaluate(el =>
                        el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(3);
                    await shot(page, "batch-triple-remaining");
                }
            } else {
                await cell(2, "failed").waitFor();
                await action(page, "image-retry").waitFor();
                await record("failed", 0);
                await action(page, "image-retry").click();
                await checkImageControls(page);
                expect(await page.locator('[data-ask-field="image-prompt"]').inputValue()).toBe(imageSample.items[1].prompt);
                expect(await action(page, "image-count").textContent()).toContain("1");
                expect(await action(page, "image-ratio").textContent()).toContain("9:16");
                await shot(page, "batch-partial-prefill");
            }
            expect(cancelled).toEqual([]);
        }
        expect(requests).toHaveLength(count);
        const attempts = (await receipt()).attempts.map(item => item.status);
        expect(attempts).toHaveLength(count);
        await interactionRecord("B-" + mode, { taskId: task.taskId, attempts, records, cancelled, restricted, measured });
    } finally {
        first.resolve();
        second.resolve();
    }
});

test("首页普通检索不请求 AI，显式选择图片模板只转交画面草稿", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { options } = await setup(harness, fake.origin, "ai_home_choice");
    const { page, context } = await harness.newPage(options);
    await mockWebSearch(context, { suggestions: [] });
    const outbound: string[] = [];
    context.on("request", (req) => {
        const url = new URL(req.url());
        if (req.method() === "POST" && url.pathname.startsWith("/api/ai/"))
            outbound.push(url.pathname);
    });
    const query = page.locator("#search-query");
    const prompt = "Lakeside station";
    const imageQuery = "/生图 " + prompt;
    await page.clock.install();
    await runE2eStep(
        "ordinary search retains literal @ and slash",
        async () => {
            for (const text of ["@文档 Sample", imageQuery]) {
                await page.goto(harness.origin);
                await query.fill(text);
                await query.press("Enter");
                await page.waitForURL(/bing\.com\/search/);
                expect(new URL(page.url()).searchParams.get("q")).toBe(text);
                expect(outbound).toEqual([]);
            }
        },
    );
    await runE2eStep("copy completion does not dismiss the newly opened workbench", async () => {
        await page.goto(harness.origin);
        await query.waitFor();
        await page.keyboard.press("Control+k");
        const palette = page.locator(".command-palette-input");
        await palette.fill("123+456");
        await page.locator(".command-palette-calc-value").waitFor();
        await action(page, "palette-workbench").waitFor();
        await palette.press("Enter");
        await page.locator(".command-palette-badge--copied").waitFor();
        await action(page, "palette-workbench").press("Enter");
        await action(page, "workbench-draft").waitFor();
        await page.clock.fastForward(800);
        expect(await action(page, "workbench-draft").inputValue()).toBe("123+456");
        await page.keyboard.press("Escape");
    });
    await runE2eStep(
        "explicit handoff never dispatches the template",
        async () => {
            await page.goto(harness.origin);
            await query.fill(imageQuery);
            await action(page, "home-workbench").first().click();
            await dialog(page).locator('[data-ask-template="image"]').click();
            const edited = prompt + " at dusk";
            await action(page, "workbench-draft").fill(edited);
            await action(page, "template-apply").click();
            await action(page, "apply-workbench").click();
            await page.waitForURL(/\/ask(?:\?|$)/);
            const text = page.locator(".image-studio-card").getByRole("textbox");
            expect(await text.inputValue()).toBe(edited);
            expect(
                await page.evaluate(() => JSON.stringify(history.state)),
            ).not.toContain(prompt);
            expect(await action(page, "image-submit").isEnabled()).toBe(false);
            expect(outbound).toEqual([]);
            expect(fake.chatBodies).toHaveLength(0);
            await page.keyboard.press("Escape");
            await text.waitFor({ state: "hidden" });
            await input(page).waitFor();
        },
    );
});
