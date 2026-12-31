import { expect, test } from "vitest";
import sharp from "sharp";
import { readLimits, updateLimits } from "../../src/features/ai/usage-ledger.ts";
import type { TaskSnapshot } from "../../src/shared/ai/tasks.ts";
import { createRandomId } from "../src/lib/random-id.ts";
import {
    action, dialog, enableImageTarget, fixture, input, send, setup, shot,
} from "./helpers/ai-conversation.ts";
import { mockWebSearch, scopedEnv, startFakeAiProvider } from "./helpers/fake-ai.ts";
import { apiRequest, openE2eHarness } from "./helpers/production-app.ts";
import { runE2eStep } from "./helpers/step.ts";

test.each(["history", "temporary", "switch"])("首张图片排队时模型失效，仅在原会话恢复草稿且不再次派发（%s）", async (mode) => {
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
    const description = page.locator(".image-studio-card").getByRole("textbox");
    await page.goto(start);
    if (mode === "temporary") {
        await action(page, "menu").click();
        await action(page, "toggle-history").click();
    }
    let taskId: string;
    const release = fake.hold();
    try {
        await apiRequest(page, "/api/ai/tasks", "POST", {
            kind: "chat", requestKey: createRandomId(), payload: { message: "queue-holder" },
        });
        await expect.poll(() => fake.chatBodies.filter((b) => b.stream).length).toBe(1);
        await action(page, "settings").click();
        await action(page, "image-create").click();
        await description.fill(prompt);
        await page.locator('.image-studio-card [data-ask-field="image-model"]').click();
        await page.locator('[role="option"]').filter({ hasText: model }).click();
        const submitted = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/ai/tasks" && r.request().method() === "POST");
        await action(page, "image-submit").click();
        const response = await submitted;
        const { data: queued } = await response.json();
        expect(queued.status).toBe("queued");
        expect(queued.conversationId).toBe(queued.taskId);
        taskId = queued.taskId;
        expect(response.request().postDataJSON().payload.historyEnabled).toBe(mode !== "temporary");
        await page.waitForURL(start + "/" + taskId);
        await action(page, "stop").waitFor();
        if (mode === "switch") {
            await page.locator('[data-ask-conversation="' + user.conversationId + '"]').click();
            await page.waitForURL(start + "/" + user.conversationId);
        }
        await apiRequest(page, "/api/ai/models/" + response.request().postDataJSON().payload.modelPk, "PATCH", { enabled: false });
    } finally {
        release();
    }
    const receipt = () => apiRequest<TaskSnapshot>(page, "/api/ai/tasks/" + taskId);
    await expect.poll(receipt).toMatchObject({ status: "failed", conversationId: null, attempts: [] });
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
        await page.locator(".ask-page-banner").filter({ hasText: reason! }).waitFor();
        expect(await page.locator(".ask-generation-status").count()).toBe(0);
        expect(await page.locator(".ask-composer__toolbar").evaluate((toolbar) =>
            toolbar.getBoundingClientRect().bottom <= toolbar.closest(".ask-empty-layout")!.getBoundingClientRect().bottom + 1,
        )).toBe(true);
        await shot(page, "image-recovered-" + mode);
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
    const proposal = "a train by a lake";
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
    const model = await enableImageTarget(harness, page, user.providerId);
    const path = harness.origin + "/ask/" + user.conversationId;
    const description = page.locator(".image-studio-card").getByRole("textbox");
    const chooseModel = async () => {
        await page.locator('.image-studio-card [data-ask-field="image-model"]').click();
        await page.locator('[role="option"]').filter({ hasText: model }).click();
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
            await shot(page, "review-proposal");
            await page.keyboard.press("Escape");
            await description.waitFor({ state: "hidden" });
            await page.waitForFunction(() => document.activeElement?.matches('[data-ask-action="image-review"]'));
            expect(requests).toHaveLength(1);
            await action(page, "image-review").click();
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
            const gallery = dialog(page).locator(".image-gallery__tile");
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
        await action(page, "image-more").click();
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
        await card.getByRole("checkbox").first().click();
        const file = card.locator('input[type="file"]');
        await file.setInputFiles({ name: "station.png", mimeType: "image/png", buffer: graphic });
        const proof = card.locator(".image-studio-proof");
        await proof.evaluate((img: HTMLImageElement) => img.decode());
        await action(page, "manage-image-models").click();
        await page.locator(".ask-model-settings .ai-settings-root").waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".ask-model-settings").waitFor({ state: "hidden" });
        expect(await description.inputValue()).toBe("keep the station sign");
        expect(await file.evaluate((input: HTMLInputElement) => input.files?.[0]?.name)).toBe("station.png");
        await proof.evaluate((img: HTMLImageElement) => img.decode());
        expect(requests).toHaveLength(2);
    });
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
