import type { DocumentDto } from "../../src/shared/documents.ts";
import type { ArtifactLink } from "../../src/shared/ai/artifacts.ts";
import { AiBlobStore } from "../../src/internal/storage/binary-asset-store.ts";
import { readFromGallery, seedGalleryReading } from "./helpers/ai-reading.ts";
import sharp from "sharp";
import { createRandomId } from "../src/lib/random-id.ts";
import { AiSpaceService } from "../../src/features/ai/space-service.ts";
import { aiModels, aiProviders } from "../../src/db/ai-schema.ts";
import { startHttpServer } from "../../src/internal/fs/runtime.ts";
import type { ContextPreview } from "../../src/shared/ai/context.ts";
import type { SourceSelection } from "../../src/shared/ai/sources.ts";
import { saveBackground } from "../../src/features/ai/context-references.ts";
import { redact } from "../../src/features/ai/task-state.ts";
import { checkResearchFooter, configureResearch, modelRow, providerFooter, setting, visibleAction } from "./helpers/ai-panels.ts";
import { interactionRecord } from "./helpers/ai-image-interactions.ts";
import { settlePresentation } from "./helpers/browser.ts";
import type { Page, Request } from "playwright";
import { expect, test } from "vitest";
import { encryptApiKey } from "../../src/features/ai/crypto.ts";
import {
    scopedEnv,
    startFakeAiProvider,
} from "./helpers/fake-ai.ts";
import {
    apiRequest,
    FIXTURE_MARKDOWN_CONTENT,
    openE2eHarness,
    seedAiSessionUser,
    seedSessionUser,
} from "./helpers/production-app.ts";
import { runE2eStep } from "./helpers/step.ts";
import { openNoteRows } from "./helpers/library.ts";
import { identitySample, imageSample, readSample, seedReading } from "./helpers/ai-workspace-samples.ts";
import {
    action, closed, closeContext, dialog, enableImageTarget, fixture, input, reply, send, setup, shot, viewport,
} from "./helpers/ai-conversation.ts";

async function openContext(page: Page) {
    const chip = page.locator('[data-ask-range-summary] [data-ask-action="context"]');
    if (await chip.isVisible()) return chip.click();
    await action(page, "settings").click();
    await action(page, "context").click();
}

test("同模型新建草稿恢复保存的生成参数，不沿用上次临时调整", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { options } = await setup(harness, fake.origin, "ai_draft_defaults");
    const { page } = await harness.newPage(options);
    const saved = await page.request.patch(harness.origin + "/api/preferences", {
        headers: { Origin: harness.origin },
        data: { aiGenerationDefaults: { default: { temperature: 0.35, maxTokens: 2048 } } },
    });
    expect(saved.ok()).toBe(true);
    await page.goto(harness.origin + "/ask");
    const openSettings = async () => {
        await action(page, "settings").click();
        await page.locator(".ask-generation-settings__toggle").click();
    };
    const temperature = page.getByRole("slider", { name: "Temperature" });
    await openSettings();
    await expect.poll(() => temperature.inputValue()).toBe("0.35");
    await temperature.press("End");
    await expect.poll(() => temperature.inputValue()).toBe("2");
    await page.keyboard.press("Escape");
    await page.locator('[data-ask-action="new"]:visible').click();
    await openSettings();
    await expect.poll(() => temperature.inputValue()).toBe("0.35");
    expect(await page.getByRole("slider", { name: "Max Tokens" }).inputValue()).toBe("2048");
    await shot(page, "draft-generation-defaults");
});

test("空间导入、按版本预览、明确重核对与旁支返回，不改变主线草稿", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { options } = await setup(harness, fake.origin, "ai_space_flow");
    const { page } = await harness.newPage(options);
    const instruction = "Prefer train numbers. SPACE-INSTRUCTION-39";
    const material = "North line Q-772 departs at 09:30.";
    const space = page.locator("[data-ask-space]");
    await runE2eStep("import only on explicit submission", async () => {
        await page.goto(harness.origin + "/ask");
        await action(page, "create-space").click();
        await dialog(page).locator('[name="name"]').fill("North line");
        await dialog(page).locator('[name="instruction"]').fill(instruction);
        await dialog(page).locator('[type="submit"]').click();
        await space.getByRole("heading", { name: "North line" }).waitFor();
        await action(page, "space-sources").click();
        await action(page, "add-source").click();
        await page.locator('[data-ask-field="source-kind"]').click();
        // e2e-copy-ok: source import mode selection
        await page.locator('[role="option"]').filter({ hasText: "粘贴文字" }).click();
        await page
            .locator('[data-ask-field="source-title"]')
            .fill("Schedule 2026");
        await page.locator('[data-ask-field="source-body"]').fill(material);
        await action(page, "preview-source").click();
        await action(page, "import-source").waitFor();
        const response = await page.request.get(
            harness.origin + "/api/ai/sources",
        );
        expect((await response.json()).data).toEqual([]);
        await action(page, "import-source").click();
        await action(page, "view-source").click();
        await dialog(page)
            .getByText(material, { exact: false })
            .first()
            .waitFor();
        await shot(page, "source");
        await closed(page, "view-source");
        await action(page, "space-chat").click();
    });
    await runE2eStep(
        "closing the preview keeps the draft and an edited question sends directly",
        async () => {
            await input(page).fill("Q-772?");
            await openContext(page);
            await action(page, "context-add").click();
            await action(page, "select-sources").click();
            const choice = dialog(page)
                .locator("[data-ask-source]")
                .filter({ hasText: "Schedule 2026" });
            await choice.getByRole("checkbox").click();
            await dialog(page)
                .locator('[data-ask-preview="ready"]')
                .getByText(/Schedule 2026/)
                .first()
                .waitFor();
            await closeContext(page);
            expect(await input(page).inputValue()).toBe("Q-772?");
            expect(fake.chatBodies).toHaveLength(0);
            await send(page, "Q-772 departure?");
            expect(await action(page, "confirm-send").count()).toBe(0);
            expect(await action(page, "approve-cost").count()).toBe(0);
            await page.waitForURL(/\/ask\/[^/]+$/);
            await page
                .locator("[data-answer-id]")
                .filter({ hasText: reply })
                .first()
                .waitFor();
            await page
                .locator("[data-ask-open-space] small")
                .filter({ hasText: /^1$/ })
                .waitFor();
            const sent = fake.chatBodies.filter((body) => body.stream);
            expect(sent).toHaveLength(1);
            expect(JSON.stringify(sent[0].messages)).toContain(instruction);
            expect(JSON.stringify(sent[0].messages)).toContain(material);
        },
    );
    await runE2eStep(
        "side thread does not replace the active path or main draft",
        async () => {
            const answer = page.locator("[data-answer-id]").first();
            const active = await answer.getAttribute("data-answer-id");
            const id = new URL(page.url()).pathname.split("/")[2];
            await input(page).fill("unsent on main");
            await answer.hover();
            await page
                .locator(
                    '[data-message-id="' +
                        active +
                        '"] [data-ask-action="message-menu"]',
                )
                .click();
            await action(page, "side").click();
            await action(page, "return-from-side").waitFor();
            await send(page, "only on side");
            expect(await action(page, "approve-cost").count()).toBe(0);
            await page
                .locator("[data-answer-id]")
                .filter({ hasText: reply })
                .nth(1)
                .waitFor();
            await action(page, "return-from-side").click();
            await expect
                .poll(() => input(page).inputValue())
                .toBe("unsent on main");
            expect(
                await page.locator("[data-answer-id]").allTextContents(),
            ).toHaveLength(1);
            const state = await harness.app.store.nativeTransaction((db) =>
                db
                    .prepare(
                        "SELECT c.active_leaf_message_id AS leaf, q.parent_message_id AS parent, q.side_thread_id AS side FROM ai_conversations c JOIN ai_messages q ON q.conversation_id=c.id WHERE c.id=? AND q.content=?",
                    )
                    .get(id, "only on side"),
            );
            expect(state).toMatchObject({
                leaf: active,
                parent: active,
                side: expect.any(String),
            });
            await page.reload();
            await input(page).waitFor();
            await expect
                .poll(() => input(page).inputValue())
                .toBe("unsent on main");
            expect(fake.chatBodies.filter((b) => b.stream)).toHaveLength(2);
        },
    );
});

test("空间首页直接提问只派发一次，沿用所选空间的背景", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_space_send");
    const instruction = "SPACE-DIRECT-579";
    const space = await new AiSpaceService(harness.app.store).create(user.id, { name: "North", instruction });
    const { page } = await harness.newPage(options);
    await page.goto(harness.origin + "/ask/" + user.conversationId);
    await page.locator('[data-ask-open-space="' + space.id + '"]').click();
    await page.locator("[data-ask-space] form textarea").fill("direct-question");
    await action(page, "space-chat").click();
    await page.locator("[data-answer-id]").filter({ hasText: reply }).waitFor();
    const sent = fake.chatBodies.filter((b) => b.stream);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0].messages)).toContain(instruction);
    expect(JSON.stringify(sent[0].messages)).toContain("direct-question");
    expect(new URL(page.url()).pathname).not.toBe("/ask/" + user.conversationId);
});

test("跨端 A→B→A：重连恢复进行中回答，旧客户端的失败续问可找回且不覆盖草稿", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(
        harness,
        fake.origin,
        "ai_two_devices",
    );
    const { page } = await harness.newPage(options);
    const peer = await harness.newPage(options);
    const path = harness.origin + "/ask/" + user.conversationId;
    const db = harness.app.store;
    const state = () =>
        db.nativeTransaction((sql) =>
            sql
                .prepare(
                    "SELECT active_leaf_message_id AS leaf, branch_revision AS revision FROM ai_conversations WHERE id=?",
                )
                .get(user.conversationId),
        );
    const taskStates = () =>
        db.nativeTransaction((sql) =>
            sql
                .prepare(
                    "SELECT status FROM ai_tasks WHERE conversation_id=? ORDER BY created_at,id",
                )
                .all(user.conversationId)
                .map((row) => row.status),
        );
    await Promise.all([page.goto(path), peer.page.goto(path)]);
    const initial = await state();
    const release = fake.hold();
    try {
        await runE2eStep(
            "a single stream survives reload and a legacy client can still submit a successor",
            async () => {
                const response = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/ai/chat/stream");
                await send(page, "held-question");
                const predecessorId = (await response).headers()["x-ai-task-id"];
                expect(predecessorId).toBeTruthy();
                await action(page, "stop").waitFor();
                expect(await action(page, "send").count()).toBe(0);
                await expect.poll(() => fake.chatBodies.filter((b) => b.stream).length).toBe(1);
                await apiRequest(peer.page, "/api/ai/tasks", "POST", {
                    kind: "chat", requestKey: createRandomId(), predecessorId,
                    payload: { message: "queued-question", conversationId: user.conversationId,
                        expectedRevision: 0, expectedBranchRevision: initial!.revision,
                        expectedActiveLeafMessageId: user.assistantMessageId },
                });
                await expect.poll(taskStates).toEqual(["running", "queued"]);
                await page.reload();
                await action(page, "stop").waitFor();
                await page.locator(".ask-assistant-msg-container").filter({ hasText: fixture.firstWords.trim() }).waitFor();
                await input(page).fill("draft before offline");
                await page.context().setOffline(true);
                await page.waitForFunction(() => !navigator.onLine);
            },
        );
        await runE2eStep(
            "second session changes active leaf twice",
            async () => {
                for (const [offset, leaf] of [
                    user.userMessageId,
                    user.assistantMessageId,
                ].entries()) {
                    const changed = await peer.context.request.patch(
                        harness.origin +
                            "/api/ai/conversations/" +
                            user.conversationId,
                        {
                            headers: { Origin: harness.origin },
                            data: {
                                activeLeafMessageId: leaf,
                                expectedBranchRevision:
                                    Number(initial!.revision) + offset,
                            },
                        },
                    );
                    if (!changed.ok()) throw Error(await changed.text());
                    expect((await state())?.leaf).toBe(leaf);
                }
                // The conversation and the sidebar are independent reads. Keep only the latter offline.
                await page.route("**/api/ai/conversations", (route) =>
                    route.request().method() === "GET" ? route.abort("internetdisconnected") : route.continue());
                await page.context().setOffline(false);
                await action(page, "stop").waitFor();
                expect(await input(page).inputValue()).toBe(
                    "draft before offline",
                );
            },
        );
    } finally {
        release();
    }
    await runE2eStep(
        "failed successor stays recoverable, result remains linked to original parent",
        async () => {
            await expect.poll(taskStates).toEqual(["succeeded", "failed"]);
            expect(await state()).toMatchObject({
                leaf: user.assistantMessageId,
                revision: Number(initial!.revision) + 2,
            });
            const held = await db.nativeTransaction((sql) =>
                sql
                    .prepare(
                        "SELECT q.parent_message_id AS parent, a.content AS result FROM ai_messages q JOIN ai_messages a ON a.parent_message_id=q.id WHERE q.conversation_id=? AND q.content=?",
                    )
                    .get(user.conversationId, "held-question"),
            );
            expect(held).toMatchObject({
                parent: user.assistantMessageId,
                result: expect.stringContaining(reply),
            });
            await action(page, "recover-question").click();
            await expect.poll(() => input(page).inputValue()).toBe("draft before offline\nqueued-question");
            const recovered = page.locator('[data-ask-notice="recovered"]');
            await recovered.waitFor();
            await action(page, "retry-history").waitFor();
            await shot(page, "recovered-with-history-offline");
            await page.context().setOffline(true);
            await page.locator('[data-ask-notice="recovered"][data-offline=true]').waitFor();
            expect(await recovered.getByRole("status").count()).toBe(1);
            expect(await page.locator('[data-ask-notice="send"]').count()).toBe(0);
            await shot(page, "recovered-offline");
            const offline = await recovered.innerText();
            await page.context().setOffline(false);
            await expect.poll(() => recovered.getAttribute("data-offline")).toBeNull();
            expect(await recovered.innerText()).not.toBe(offline);
            await page.unroute("**/api/ai/conversations");
            await action(page, "retry-history").click();
            await action(page, "retry-history").waitFor({ state: "detached" });
            expect(await page.locator('[data-ask-notice="read"],[data-ask-notice="send"]').count()).toBe(0);
            await shot(page, "recovered-draft");
            const restored = await input(page).inputValue();
            const clearDraft = async () => {
                await action(page, "settings").click();
                await action(page, "clear-draft").click();
                await action(page, "undo-clear-draft").waitFor();
                expect(await input(page).inputValue()).toBe("");
            };
            await clearDraft();
            expect(await recovered.count()).toBe(0);
            await action(page, "undo-clear-draft").press("Enter");
            await expect.poll(() => input(page).inputValue()).toBe(restored);
            await clearDraft();
            await input(page).fill("fresh after clear");
            await action(page, "undo-clear-draft").waitFor({ state: "detached" });
            expect(await input(page).inputValue()).toBe("fresh after clear");
            await interactionRecord("A-offline", { offline, restored, nextDraft: await input(page).inputValue(),
                streams: fake.chatBodies.filter(b => b.stream).length });
            expect(fake.chatBodies.filter((b) => b.stream)).toHaveLength(1);
            await send(page, "explicit continuation");
            await page
                .locator("[data-answer-id]")
                .filter({ hasText: reply })
                .first()
                .waitFor();
            const next = await db.nativeTransaction((sql) =>
                sql
                    .prepare(
                        "SELECT parent_message_id AS parent FROM ai_messages WHERE conversation_id=? AND content=?",
                    )
                    .get(user.conversationId, "explicit continuation"),
            );
            expect(next?.parent).toBe(user.assistantMessageId);
            const requests = fake.chatBodies.filter((b) => b.stream);
            expect(requests).toHaveLength(2);
            expect(JSON.stringify(requests[1])).not.toMatch(
                /queued-question|held-question|receipt-728/,
            );
        },
    );
});

test("新账户在窄窗核对代理目录：逐项采纳、保存重开，未确认项与联网偏好不变", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const calls: { path: string; method: string; keySent: boolean }[] = [];
    const chat = "gpt-6.3-astra", draw = "gpt-image-2", unknown = "gpt-image-2.6-flare";
    const server = await startHttpServer((request) => {
        const path = new URL(request.url).pathname;
        calls.push({ path, method: request.method, keySent: request.headers.has("Authorization") });
        return path === identitySample.path + "/models"
            ? Response.json({ object: "list", data: [chat, draw, unknown].map((id) => id === chat && calls.length > 1 ? { id, streaming: true } : { id }) })
            : new Response(null, { status: 404 });
    }, { hostname: "127.0.0.1", port: 0 });
    try {
        await using harness = await openE2eHarness();
        const owner = await seedSessionUser(harness.app, { username: "provider_review", plainAppearance: true });
        const { page } = await harness.newPage({ storageState: await harness.sessionOf(owner),
            viewport: { width: 320, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
        const base = "http://127.0.0.1:" + server.port + identitySample.path;
        const providerAction = (name: string) => setting(page, name);
        const choice = (id: string, field: string) => page.locator(
            'section[aria-label="' + id + '"] [data-model-choice="' + field + '"]',
        );
        const row = (id: string) => modelRow(page, id);
        const preferences = () => apiRequest<{ aiGenerationDefaults?: { tools?: unknown } }>(page, "/api/preferences");
        await page.goto(harness.origin + "/settings/ai");
        const defaults = (await preferences()).aiGenerationDefaults?.tools;
        await providerAction("add-provider").click();
        await page.locator("#ai-provider-name").fill(identitySample.provider);
        const address = page.locator("#ai-provider-base-url");
        const key = page.locator("#ai-api-key");
        await address.fill(base + "/old");
        await key.fill("sk-synthetic-previous");
        await address.fill(base);
        expect(await key.inputValue()).toBe("");
        await key.fill("sk-synthetic-fixture");
        expect(await page.locator("#ai-api-key-hint").textContent()).toContain(base);
        await dialog(page).locator("details > summary").click();
        expect(await page.locator("#ai-discovery-mode").count()).toBe(0);
        const protocol = page.locator("#ai-provider-protocol");
        for (const size of [{ width: 640, height: 375 }, { width: 320, height: 844 }]) {
            await page.setViewportSize(size);
            await protocol.scrollIntoViewIfNeeded();
            await visibleAction(protocol);
            await providerFooter(page, "fetch-models");
            await shot(page, "provider-advanced-" + size.width);
        }
        expect(calls).toEqual([]);
        await providerAction("fetch-models").tap();
        await choice(chat, "suggestions").waitFor();
        const directory = { path: identitySample.path + "/models", method: "GET", keySent: true };
        expect(calls).toEqual([directory]);
        expect(await choice(chat, "suggestions").getAttribute("aria-checked")).toBe("false");
        expect(await choice(draw, "imageGeneration").getAttribute("aria-checked")).toBe("false");
        expect(await choice(draw, "imageEditing").getAttribute("aria-checked")).toBe("false");
        await providerFooter(page, "apply-models");
        await shot(page, "provider-review-320");
        await choice(chat, "suggestions").tap();
        expect(await choice(chat, "suggestions").getAttribute("aria-checked")).toBe("true");
        await choice(draw, "imageGeneration").tap();
        expect(await choice(draw, "imageGeneration").getAttribute("aria-checked")).toBe("true");
        expect(await choice(unknown, "imageGeneration").getAttribute("aria-checked")).toBe("false");
        await providerAction("apply-models").click();
        await row(chat).waitFor();
        await page.reload();
        await page.setViewportSize({ width: 640, height: 375 });
        const config = async (id: string, expected: Record<string, boolean>) => {
            await row(id).locator('[data-ai-action="configure-model"]').click();
            const advanced = providerAction("advanced-capabilities");
            const save = providerAction("save-capabilities");
            await visibleAction(save);
            expect(await dialog(page).locator("[data-model-identity]").innerText()).toContain(id);
            expect(await advanced.evaluate(el => el.parentElement?.hasAttribute("open"))).toBe(false);
            await advanced.press("Enter");
            for (const [name, enabled] of Object.entries(expected)) {
                expect(await page.locator("#manual-" + name).getAttribute("aria-checked")).toBe(String(enabled));
            }
            if (id === chat) {
                expect(await page.locator("#ai-native-web-search-mode").textContent()).toContain("Responses");
                await page.locator("#ai-native-web-search-mode").scrollIntoViewIfNeeded();
                await visibleAction(page.locator("#ai-native-web-search-mode"));
                await visibleAction(save);
                await shot(page, "provider-astra-short");
                const end = dialog(page).locator("details > summary").last();
                await end.focus();
                await end.press("End");
                await visibleAction(end);
                await visibleAction(save);
                await shot(page, "provider-last-capability");
            }
            await page.keyboard.press("Escape");
            await page.locator("#ai-model-alias").waitFor({ state: "hidden" });
        };
        await config(chat, { supportsVision: true, supportsTools: true, "reasoning-toggle": true });
        await config(draw, { supportsText: false, supportsImageGeneration: true, supportsImageEditing: false });
        await config(unknown, { supportsImageGeneration: false });
        expect((await preferences()).aiGenerationDefaults?.tools).toEqual(defaults);
        expect(calls).toEqual([directory]);
        const applications: string[] = [];
        page.on("request", (req) => {
            const path = new URL(req.url()).pathname;
            if (req.method() === "POST" && path.endsWith("/apply")) applications.push(path);
        });
        await harness.app.store.nativeTransaction(db => db.prepare(
            "UPDATE ai_models SET supports_streaming=0, metadata_json=json_set(metadata_json, '$.fields.streaming', json(?)) WHERE model_id=?",
        ).run(JSON.stringify({ value: false, source: "legacy", updatedAt: 0, version: "legacy" }), chat));
        await providerAction("provider-menu").click();
        await providerAction("check-models").click();
        await providerAction("fetch-models").click();
        await choice(draw, "imageGeneration").waitFor();
        // e2e-copy-ok: unresolved streaming denial must remain visible without expanding the diff.
        const conflict = page.locator('[data-ai-risk="declaration"]').filter({ hasText: "流式声明冲突" });
        await page.setViewportSize({ width: 360, height: 844 });
        await conflict.scrollIntoViewIfNeeded();
        expect(await conflict.evaluate(el => {
            const box = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        })).toBe(true);
        await providerFooter(page, "apply-models");
        expect(await providerAction("apply-models").isDisabled()).toBe(true);
        await shot(page, "provider-streaming-conflict");
        await page.keyboard.press("Escape");
        await page.locator("[data-provider-stage]").waitFor({ state: "hidden" });
        expect(calls).toEqual([directory, directory]);
        expect(applications).toEqual([]);
        await config(draw, { supportsImageGeneration: true, supportsImageEditing: false });
    } finally {
        await server.shutdown();
    }
});

test("原位命令、引用、设置与工具隔离不派发请求，旧对话可恢复自动", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_command_scope");
    const { page } = await harness.newPage({ ...options, viewport: { width: 320, height: 844 } });
    const path = "/api/ai/conversations/" + user.conversationId;
    const patches: string[] = [];
    page.on("request", (request) => {
        if (request.method() === "PATCH") patches.push(new URL(request.url()).pathname);
    });
    const read = async () => (await apiRequest<{ conversation: { interaction?: { modelPk?: string | null; tools?: { apps?: boolean } } } }>(page, path)).conversation.interaction;
    const release = Promise.withResolvers<void>();
    await page.route((url) => url.pathname === path, async (route) => {
        await release.promise;
        await route.continue();
    }, { times: 1 });
    const field = input(page);
    try {
        await page.goto(harness.origin + "/ask/" + user.conversationId);
        await page.locator('[data-ask-state="opening"]').waitFor();
        expect(await field.isVisible()).toBe(false);
    } finally {
        release.resolve();
    }
    await runE2eStep("commands only replace the match and preserve the draft", async () => {
        await field.fill("prefix /总结 route-771");
        const commands = page.locator(".ask-command-menu");
        await commands.waitFor();
        await field.press("Enter");
        await expect.poll(() => field.inputValue()).toMatch(/^prefix 请总结.*\nroute-771$/u);
        await field.fill("/生图 station-427");
        await commands.waitFor();
        await field.press("Enter");
        const prompt = page.locator(".image-studio-card").getByRole("textbox");
        expect(await prompt.inputValue()).toBe("station-427");
        await action(page, "manage-image-models").click();
        await page.locator(".ask-model-settings .ai-settings-root").waitFor();
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.matches(".image-studio-card textarea"));
        expect(await prompt.inputValue()).toBe("station-427");
        await page.keyboard.press("Escape");
        await field.waitFor();
        expect(await field.inputValue()).toBe("/生图 station-427");
        await field.fill("keep draft ");
        const note = await apiRequest<DocumentDto>(page, "/api/documents", "POST", {
            title: "Scoped note 803", body: "content 033",
        });
        await field.pressSequentially("@");
        await page.locator(".note-mention-popover__item").filter({ hasText: note.displayTitle }).click();
        await expect.poll(() => field.inputValue()).toBe("keep draft ");
        await page.locator(".ask-composer__context-tray").filter({ hasText: note.displayTitle }).waitFor();
        await shot(page, "320-mention");
    });
    await runE2eStep("manage models returns to the same draft and focused input", async () => {
        await action(page, "model").click();
        await action(page, "manage-models").click();
        await page.locator(".ask-model-settings .ai-settings-root").waitFor();
        const modelFits = () => page.locator("[data-ai-model]").first().evaluate((row) => {
            const bounds = row.getBoundingClientRect();
            const identity = row.querySelector(".ai-model-identity")!.getBoundingClientRect();
            return identity.width > 100 && Array.from(row.querySelectorAll("button")).every((button) => {
                const control = button.getBoundingClientRect();
                return control.left >= bounds.left - 1 && control.right <= bounds.right + 1;
            });
        });
        await expect.poll(modelFits).toBe(true);
        await shot(page, "320-manage");
        await page.setViewportSize({ width: 375, height: 744 });
        await expect.poll(modelFits).toBe(true);
        await shot(page, "375-manage");
        await page.setViewportSize({ width: 640, height: 375 });
        await page.locator(".ask-model-settings .ai-settings-root").waitFor();
        await expect.poll(modelFits).toBe(true);
        await shot(page, "short-manage");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.matches(".ask-composer__textarea"));
        expect(await field.inputValue()).toBe("keep draft ");
        await page.setViewportSize({ width: 320, height: 844 });
        await action(page, "model").click();
        await action(page, "auto-model").click();
        await expect.poll(read).toMatchObject({ modelPk: null });
        await action(page, "model").click();
        await page.getByRole("menuitemradio").first().click();
        await expect.poll(read).toMatchObject({ modelPk: user.modelId });
    });
    await runE2eStep("only an explicit default writes account retrieval preferences", async () => {
        const apps = page.locator('[data-ask-tool="apps"]');
        await action(page, "settings").click();
        await apps.click();
        await expect.poll(read).toMatchObject({ modelPk: user.modelId, tools: { apps: true } });
        expect(patches.filter((p) => p === "/api/preferences")).toEqual([]);
        await page.reload();
        await action(page, "settings").click();
        await expect.poll(() => apps.getAttribute("aria-checked")).toBe("true");
        const saved = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/preferences" && r.request().method() === "PATCH");
        await action(page, "save-tool-defaults").click();
        expect((await saved).ok()).toBe(true);
        await page.goto(harness.origin + "/ask");
        await action(page, "settings").click();
        await expect.poll(() => apps.getAttribute("aria-checked")).toBe("true");
        await apps.click();
        await expect.poll(() => apps.getAttribute("aria-checked")).toBe("false");
        expect(patches.filter((p) => p === "/api/preferences")).toEqual(["/api/preferences"]);
        expect(fake.chatBodies).toHaveLength(0);
    });
    await runE2eStep("temporary overrides do not persist when switching back before the first send", async () => {
        await page.keyboard.press("Escape");
        const toggle = async () => {
            await action(page, "menu").click();
            await action(page, "toggle-history").click();
        };
        await toggle();
        await action(page, "model").click();
        await page.getByRole("menuitemradio").first().click();
        await action(page, "settings").click();
        const apps = page.locator('[data-ask-tool="apps"]');
        await expect.poll(() => apps.getAttribute("aria-checked")).toBe("false");
        await page.keyboard.press("Escape");
        await toggle();
        await action(page, "settings").click();
        await expect.poll(() => apps.getAttribute("aria-checked")).toBe("true");
        await page.keyboard.press("Escape");
        expect(patches.filter((p) => p === "/api/preferences")).toEqual(["/api/preferences"]);
        expect(fake.chatBodies).toHaveLength(0);
    });
    await runE2eStep("disabling the last model in settings keeps the new text and file draft live", async () => {
        await page.setViewportSize(viewport);
        await field.fill("draft for the restored model");
        await action(page, "add").click();
        const chooser = page.waitForEvent("filechooser");
        await action(page, "attach").click();
        await action(page, "attach").waitFor({ state: "detached" });
        await (await chooser).setFiles({ name: "note-803.txt", mimeType: "text/plain", buffer: Buffer.from("local-803") });
        const chip = page.locator(".ask-composer__attachment-chip");
        expect(await chip.textContent()).toContain("note-803.txt");
        await action(page, "model").click();
        await action(page, "manage-models").click();
        const enabled = page.locator("[data-ai-model]").getByRole("switch");
        for (const state of [false, true]) {
            const updated = page.waitForResponse((response) =>
                new URL(response.url()).pathname === "/api/ai/capabilities" && response.ok(),
            );
            await enabled.click();
            await updated;
            await expect.poll(() => enabled.getAttribute("aria-checked")).toBe(String(state));
            expect(await field.inputValue()).toBe("draft for the restored model");
            expect(await chip.textContent()).toContain("note-803.txt");
        }
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.matches(".ask-composer__textarea"));
        expect(await field.inputValue()).toBe("draft for the restored model");
        expect(await chip.textContent()).toContain("note-803.txt");
        expect(fake.chatBodies).toHaveLength(0);
    });
});

test("普通图片附件在准备期间保持视觉接收方，发送一次直接派发一次", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_vision_submission");
    const { page, context } = await harness.newPage(options);
    const changed = await context.request.patch(harness.origin + "/api/ai/models/" + user.modelId, {
        headers: { Origin: harness.origin }, data: { supportsVision: true },
    });
    if (!changed.ok()) throw Error(await changed.text());
    const graphic = await sharp({
        create: { width: 96, height: 64, channels: 3, background: "#287e96" },
    }).png().toBuffer();
    await page.goto(harness.origin + "/ask");
    await action(page, "add").click();
    const chooser = page.waitForEvent("filechooser");
    await action(page, "attach").click();
    await action(page, "attach").waitFor({ state: "detached" });
    await (await chooser).setFiles({ name: "proof.png", mimeType: "image/png", buffer: graphic });
    await page.locator(".ask-composer__attachment-chip").waitFor();
    expect(fake.chatBodies).toHaveLength(0);
    fake.release();
    await send(page, "Name this color");
    expect(await action(page, "approve-cost").count()).toBe(0);
    await page.locator("[data-answer-id]").filter({ hasText: reply }).first().waitFor();
    const sent = fake.chatBodies.filter(body => body.stream);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0].messages)).toContain("data:image/");
});

test.each([false, true])("工作台在文档转私密时收起预览并拒绝迟到的正文（延迟读取：%s）", async (delayed) => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { options } = await setup(harness, fake.origin, "ai_review_revoke");
    const { page } = await harness.newPage(options);
    const connected = page.waitForResponse((res) =>
        new URL(res.url()).pathname === "/api/documents/events" && res.ok());
    await page.goto(harness.origin);
    await connected;
    const password = "review-lock-test";
    await apiRequest(page, "/api/documents/lock/setup", "POST", {
        password, autoLockPolicy: "on_leave", unlockSession: false,
    });
    const target = await apiRequest<DocumentDto>(page, "/api/documents", "POST", {
        title: "Preview-" + delayed, body: "Private-409-" + delayed,
    });
    const question = "@文档 Keep my question";
    await page.locator("#search-query").fill(question);
    const aiGroup = page.locator('[data-omnibox-group="ai"]').filter({ hasText: question });
    await aiGroup.locator('[data-ask-action="home-workbench"]').click();
    expect(await action(page, "workbench-draft").inputValue()).toBe(question);
    const path = "/api/documents/" + target.id;
    const release = Promise.withResolvers<void>();
    const read = Promise.withResolvers<void>();
    if (delayed) await page.route("**" + path, async (route) => {
        const response = await route.fetch();
        read.resolve();
        await release.promise;
        await route.fulfill({ response });
    }, { times: 1 });
    const preview = dialog(page).locator("textarea[readonly]");
    try {
        await dialog(page).locator('[data-ask-document-id="' + target.id + '"]').click();
        if (delayed) await read.promise;
        else expect(await preview.inputValue()).toBe(target.body);
        await apiRequest(page, path + "/lock", "POST", { password });
        await dialog(page).getByRole("alert").first().waitFor();
    } finally {
        release.resolve();
    }
    await dialog(page).locator("input[type=text], input:not([type])").first().waitFor();
    expect(await preview.count()).toBe(0);
    expect(await dialog(page).locator('[data-ask-document-id="' + target.id + '"]').count()).toBe(0);
    expect(await action(page, "workbench-draft").inputValue()).toContain("Keep my question");
    await page.keyboard.press("Escape");
    await dialog(page).waitFor({ state: "hidden" });
    expect(fake.chatBodies).toHaveLength(0);
});

test("撤销新建与另一个窗口的可编辑访问互斥", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_creation_undo");
    const { page, context } = await harness.newPage(options);
    await page.goto(harness.origin + "/ask/" + user.conversationId);
    await page.locator('[data-answer-id="' + user.assistantMessageId + '"]').hover();
    await action(page, "save-answer").click();
    await action(page, "save-document").click();
    const saved = page.waitForResponse((res) => res.request().method() === "POST" &&
        new URL(res.url()).pathname === "/api/ai/artifacts");
    await action(page, "submit-document").click();
    await action(page, "undo-document").waitFor();
    const id: string = (await (await saved).json()).data.documentId;
    const path = "/api/documents/" + id;
    const open = async () => {
        const other = await context.newPage();
        await other.goto(harness.origin + "/?view=notes");
        const panel = await openNoteRows(other);
        await panel.locator('[data-document-id="' + id + '"] h4 button').click();
        return other;
    };
    const editor = await open();
    await editor.locator('[data-notes-field="title"]').waitFor();
    await action(page, "undo-document").click();
    await dialog(page).getByRole("alert").waitFor();
    expect((await apiRequest<DocumentDto>(page, path)).version).toBe(1);
    await editor.close();
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    await page.route("**" + path + "?version=*", async (route) => {
        started.resolve();
        await release.promise;
        await route.continue();
    }, { times: 1 });
    try {
        await action(page, "undo-document").click();
        await started.promise;
        const opening = await open();
        await opening.waitForFunction(async (id) => (await navigator.locks.query()).pending?.some(
            (lock) => lock.name?.endsWith(":" + id) && lock.mode === "shared"), id);
        expect(await opening.locator('[data-notes-field="title"]').count()).toBe(0);
        release.resolve();
        await action(page, "undo-document").waitFor({ state: "hidden" });
        await opening.waitForFunction(async (id) => !(await navigator.locks.query()).pending?.some(
            (lock) => lock.name?.endsWith(":" + id)), id);
        expect(await opening.locator('[data-notes-field="title"]').count()).toBe(0);
        expect((await page.request.get(harness.origin + path)).status()).toBe(404);
    } finally {
        release.resolve();
    }
});

test("工作台只发送 CRLF 原文选区，回答可写回同一来源并撤销", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { options } = await setup(harness, fake.origin, "ai_range_writeback");
    const { page } = await harness.newPage(options);
    await page.goto(harness.origin);
    const selected = "PICK716";
    const target = await apiRequest<DocumentDto>(page, "/api/documents", "POST", {
        title: "Hidden title 340",
        body: "Before-109\r\nZ " + selected + "\r\nAfter-929",
    });
    const path = "/api/documents/" + target.id;
    const current = () => apiRequest<DocumentDto>(page, path);
    await runE2eStep("map the visible selection back to Markdown before sending", async () => {
        await page.locator("#search-query").fill("@文档 Explain selection");
        await action(page, "home-workbench").first().click();
        await dialog(page).locator('[data-ask-document-id="' + target.id + '"]').click();
        const source = dialog(page).locator("textarea[readonly]");
        // Read-only textareas don't support keyboard caret navigation in Chromium.
        const position = await source.evaluate((el) => {
            const style = getComputedStyle(el);
            return {
                x: parseFloat(style.paddingLeft) + parseFloat(style.fontSize) * 2.5,
                y: parseFloat(style.paddingTop) + parseFloat(style.lineHeight) * 1.5,
            };
        });
        await source.dblclick({ position });
        expect(await source.evaluate((el: HTMLTextAreaElement) =>
            el.value.slice(el.selectionStart, el.selectionEnd),
        )).toBe(selected);
        await action(page, "reference-document").click();
        await action(page, "apply-workbench").click();
        await expect.poll(() => input(page).inputValue()).toBe("Explain selection");
        await openContext(page);
        const preview = dialog(page).locator('[data-ask-preview="ready"]');
        await preview.locator('[data-ask-context-entry="' + target.id + '"]').waitFor();
        expect(await preview.innerText()).toContain("15–21");
        await closeContext(page);
        await send(page, "Explain selection precisely");
        expect(await action(page, "confirm-send").count()).toBe(0);
        expect(await action(page, "approve-cost").count()).toBe(0);
        await page.locator("[data-answer-id]").filter({ hasText: reply }).first().waitFor();
        const requests = fake.chatBodies.filter((r) => r.stream);
        expect(requests).toHaveLength(1);
        const payload = JSON.stringify(requests[0].messages);
        expect(payload).toContain("Explain selection precisely");
        expect(payload).toContain(selected);
        for (const hidden of ["Z " + selected, "Before-109", "After-929", target.displayTitle])
            expect(payload).not.toContain(hidden);
        expect((await current()).version).toBe(target.version);
    });
    await runE2eStep("review, write to the source version, and restore its exact bytes", async () => {
        const edited = "Edited response 139";
        await page.locator("[data-answer-id]").filter({ hasText: reply }).first().hover();
        await action(page, "save-answer").click();
        await action(page, "save-document").click();
        await dialog(page).locator("textarea[data-ask-document-body]").fill(edited);
        await action(page, "preview-document").click();
        await dialog(page).locator(".artifact-preview").filter({ hasText: edited }).waitFor();
        await action(page, "append-document").click();
        await dialog(page).getByRole("radio").filter({ hasText: target.displayTitle }).click();
        await dialog(page).locator("[data-ask-document-diff] ins").filter({ hasText: edited }).waitFor();
        await action(page, "submit-document").click();
        await action(page, "undo-document").waitFor();
        const saved = await current();
        expect(saved.version).toBe(target.version + 1);
        expect(saved.body.startsWith(target.body)).toBe(true);
        expect(saved.body).toContain(edited);
        const history = await apiRequest<Array<{ version: number; source: string }>>(page, path + "/versions");
        expect(history).toContainEqual(expect.objectContaining({ version: saved.version, source: "mixed" }));
        await action(page, "undo-document").click();
        await expect.poll(current).toMatchObject({ body: target.body, version: saved.version + 1 });
    });
});

test.each([true, false])("路径 E：触控从图库和同名历史进入，双端审阅冲突后只追加一次，撤销保留对端修改（触控 %s）", async (touch) => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider(fixture);
    const aiBlobs = new AiBlobStore(":memory:");
    await using harness = await openE2eHarness({ app: { aiBlobs } });
    const { user, options } = await setup(harness, fake.origin, "ai_document_conflict");
    const sample = touch ? await seedGalleryReading(harness, aiBlobs, user) : null;
    const { page } = await harness.newPage({ ...options, hasTouch: touch });
    const peer = await harness.newPage(options);
    const path = harness.origin + "/ask/" + user.conversationId;
    const title = "Station log 977";
    const base = "Line 1";
    const local = "entry-local-728";
    const remote = "entry-peer-914";
    const accept = (tab: Page) => action(tab, "submit-document");
    await Promise.all([page.goto(path), peer.page.goto(path)]);
    const journey = sample ? await readFromGallery(page, harness.origin, user, sample) : {};
    const target = await apiRequest<DocumentDto>(
        page,
        "/api/documents",
        "POST",
        { title, body: base },
    );
    const current = () =>
        apiRequest<DocumentDto>(peer.page, "/api/documents/" + target.id);
    const prepare = async (tab: Page, draft: string) => {
        await tab
            .locator('[data-answer-id="' + user.assistantMessageId + '"]')
            .hover();
        await action(tab, "save-answer").click();
        await action(tab, "save-document").click();
        await dialog(tab).locator("textarea[data-ask-document-body]").fill(draft);
        await action(tab, "preview-document").click();
        await dialog(tab)
            .locator(".artifact-preview")
            .filter({ hasText: draft })
            .waitFor();
        await action(tab, "append-document").click();
        await dialog(tab).getByRole("radio").filter({ hasText: title }).click();
        await dialog(tab)
            .locator("[data-ask-document-diff] ins")
            .filter({ hasText: draft })
            .waitFor();
    };
    await runE2eStep(
        "both devices review the same revision before any write",
        async () => {
            await Promise.all([
                prepare(page, local),
                prepare(peer.page, remote),
            ]);
            expect((await current()).body).toBe(base);
            await accept(peer.page).click();
            await action(peer.page, "undo-document").waitFor();
            await accept(page).click();
            const conflict = dialog(page).locator('[data-ask-document-conflict="' + target.id + '"]');
            await conflict.getByRole("alert").waitFor();
            await visibleAction(conflict.locator('[data-ask-action="refresh-document"]'));
            expect(await accept(page).count()).toBe(0);
            expect((await current()).body).toContain(remote);
            expect((await current()).body).not.toContain(local);
            await shot(page, touch ? "document-conflict-touch" : "document-conflict");
        },
    );
    await runE2eStep(
        "refresh diff, commit, replay, undo and reject",
        async () => {
            const before = await current();
            await action(page, "refresh-document").click();
            const diff = dialog(page).locator('[data-ask-document-diff="' + target.id + '"]');
            await diff.filter({ hasText: remote }).waitFor();
            expect(await diff.textContent()).toContain(local);
            expect(await diff.getAttribute("data-ask-document-version")).toBe(String(before.version));
            expect(await current()).toEqual(before);
            await visibleAction(accept(page));
            await shot(page, touch ? "document-updated-diff" : "document-updated-diff-desktop");
            const response = page.waitForResponse(
                (res) =>
                    res.request().method() === "POST" &&
                    new URL(res.url()).pathname === "/api/ai/artifacts",
            );
            await accept(page).click();
            await action(page, "undo-document").waitFor();
            const body = (await response).request().postDataJSON();
            await apiRequest(page, "/api/ai/artifacts", "POST", body);
            const saved = await current();
            expect(saved.body).toContain(remote);
            expect(saved.body.split(local)).toHaveLength(2);
            expect(saved.version).toBe(before.version + 1);
            const links = await apiRequest<ArtifactLink[]>(
                peer.page,
                "/api/ai/artifacts?documentId=" + target.id,
            );
            expect(
                links.some(
                    (row) =>
                        row.messageId === user.assistantMessageId &&
                        row.conversationId === user.conversationId,
                ),
            ).toBe(true);
            await action(page, "undo-document").click();
            await diff.waitFor();
            await action(page, "discard-document").click();
            await dialog(page).waitFor({ state: "hidden" });
            const restored = await current();
            expect(restored.body).toBe(before.body);
            expect(restored.version).toBe(saved.version + 1);
            expect(fake.chatBodies).toHaveLength(0);
            await interactionRecord(touch ? "E-reading" : "E-conflict-desktop", { ...journey, target: target.id, before, saved, restored, calls: fake.chatBodies.length });
        },
    );
});

async function compareAt(page: Page) {
    await action(page, "settings").click();
    await action(page, "compare").click();
    await page.locator("[data-comparison-answer]").first().waitFor();
}

async function surveySource(page: Page, spaceId: string, text: string, replace?: SourceSelection) {
    const row = await apiRequest<SourceSelection & { taskId: string }>(page, "/api/ai/spaces/" + spaceId + "/sources",
        "POST", { title: identitySample.source, kind: "text", text, replace });
    await expect.poll(async () => (await apiRequest<{ status: string }>(page, "/api/ai/tasks/" + row.taskId)).status)
        .toBe("succeeded");
    const sources = await apiRequest<SourceSelection[]>(page, "/api/ai/sources");
    const { sourceId, versionId, revision } = sources.find((item) => item.versionId === row.versionId)!;
    return { sourceId, versionId, revision };
}

async function selectSurvey(page: Page, source: SourceSelection) {
    await openContext(page);
    await action(page, "context-add").click();
    await action(page, "select-sources").click();
    await page.locator('[data-ask-source="' + source.versionId + '"]').getByRole("checkbox").click();
    await dialog(page).locator('[data-ask-preview="ready"] [data-ask-context-entry="' + source.sourceId + '"]').waitFor();
    await action(page, "context-add").click();
}

async function previewResult(request: Request) {
    const response = await request.response();
    expect(response?.status()).toBe(200);
    return (await response!.json()).data as ContextPreview;
}

test.each(["first", "Peer", "review"])("跨服务商并行回答，只转发经确认的候选或沿所选分支持续提问（%s）", async (selected) => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    await using first = await startFakeAiProvider({
        ...fixture,
        // Only the candidate contains remote images; a new ordinary answer has its own rendering policy.
        firstWords: ({ messages }) => messages.some(({ role }) => role === "assistant")
            ? fixture.firstWords : readSample.long + "\n\n" + readSample.resources + "\n\n",
    });
    await using second = await startFakeAiProvider({
        modelId: "second-chat",
        firstWords: readSample.short + "\n\n",
        lastWords: "signal-552",
    });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(
        harness,
        first.origin,
        "ai_compare_choice",
    );
    const question = readSample.question;
    const history = "private-history-894";
    const spaces = new AiSpaceService(harness.app.store);
    const space = await spaces.create(user.id, { name: "North coast" });
    await spaces.update(user.id, space.id, space.revision, { toolPreference: "off" });
    const summary = "summary-not-forwarded-856";
    await harness.app.store.nativeTransaction((db) => {
        const prior = createRandomId();
        db.prepare(
            "INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES(?,?,'user',?,1)",
        ).run(prior, user.conversationId, history);
        db.prepare(
            "UPDATE ai_messages SET content=?,parent_message_id=? WHERE id=?",
        ).run(question, prior, user.userMessageId);
        const revisions = db.prepare("UPDATE ai_conversations SET space_id=? WHERE id=? RETURNING revision, branch_revision")
            .get(space.id, user.conversationId)!;
        saveBackground(db, user.id, user.conversationId, {
            expectedRevision: Number(revisions.revision), expectedBranchRevision: Number(revisions.branch_revision),
            summary: { text: summary, throughId: user.assistantMessageId },
        }, Date.now());
    });
    const otherProvider = createRandomId();
    const otherModel = createRandomId();
    const cipher = await encryptApiKey("sk-other");
    await harness.app.store.run(async (db) => {
        const now = Date.now();
        await db
            .insert(aiProviders)
            .values({
                id: otherProvider,
                ownerUserId: user.id,
                scope: "user",
                name: "Other service",
                baseUrl: second.origin + "/v1",
                encryptedApiKey: cipher,
                createdAt: now,
                updatedAt: now,
            })
            .run();
        await db
            .insert(aiModels)
            .values({
                id: otherModel,
                providerId: otherProvider,
                modelId: "second-chat",
                displayName: "Peer",
                metadataJson: JSON.stringify({ fields: { chat: { value: true, source: "provider", version: "1", updatedAt: now } } }),
                supportsText: true,
                supportsStreaming: true,
                updatedAt: now,
            })
            .run();
    });
    const { page } = await harness.newPage(options);
    const resources: string[] = [];
    const controlledLink = "https://field-notes.invalid/read";
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: harness.origin });
    await page.context().route((url) => url.hostname === "field-notes.invalid" || url.pathname.includes("controlled-image"), async (route) => {
        resources.push(route.request().url());
        await route.fulfill({ status: 200, contentType: "text/plain", body: "coast" });
    });
    const requests: Request[] = [];
    const conversationUrl = "/api/ai/conversations/" + user.conversationId;
    const previewUrl = "/api/ai/context/preview";
    const chatUrl = "/api/ai/chat/stream";
    const snapshots: Request[] = [];
    page.on("request", (request) => {
        const url = new URL(request.url()).pathname;
        if (url.startsWith("/api/ai/comparisons/")) snapshots.push(request);
        if ((request.method() === "PATCH" && url === conversationUrl) || url === previewUrl || url === chatUrl)
            requests.push(request);
    });
    const branch = () => harness.app.store.nativeTransaction((db) => db.prepare(
        `SELECT c.active_leaf_message_id, c.branch_revision, c.revision, c.updated_at, ctx.summary_json
           FROM ai_conversations c LEFT JOIN ai_conversation_contexts ctx ON ctx.conversation_id=c.id
          WHERE c.id=?`,
    ).get(user.conversationId)!);
    let source: SourceSelection;
    const text = "follow-candidate-961";
    const material = text + ": offshore survey 50764";
    const mode = (name: string) =>
        page.locator('[data-comparison-mode="' + name + '"]');
    const target = (pk: string) =>
        page
            .locator('[data-comparison-target="' + pk + '"]')
            .getByRole("checkbox");
    const answers = page.locator("[data-comparison-answer]");
    const peer = selected === "Peer";
    const chosen = peer ? second : first;
    const other = peer ? first : second;
    const selectedText = peer ? "signal-552" : reply;
    const rejectedText = peer ? reply : "signal-552";
    const choice = answers.filter({ hasText: selectedText });
    let parent: string | null = null;
    await runE2eStep(
        "two local endpoints each receive just the question",
        async () => {
            await page.goto(harness.origin + "/ask/" + user.conversationId);
            if (!peer) source = await surveySource(page, space.id, material);
            await compareAt(page);
            await action(page, "compare-setup").click();
            await mode("parallel").click();
            await target(user.modelId).click();
            await target(otherModel).click();
            if (!peer) await page.locator('[data-comparison-source="' + source.sourceId + '"]').waitFor();
            expect(snapshots.map((r) => new URL(r.url()).pathname)).toEqual([
                "/api/ai/comparisons/" + user.conversationId + "/" + user.userMessageId,
            ]);
            expect(await action(page, "comparison-send").isEnabled()).toBe(true);
            expect(first.chatBodies).toHaveLength(0);
            expect(second.chatBodies).toHaveLength(0);
            first.hold();
            second.hold();
            try {
                await action(page, "comparison-send").click();
                expect(await action(page, "approve-cost").count()).toBe(0);
                await expect
                    .poll(() => [
                        first.chatBodies.length,
                        second.chatBodies.length,
                    ])
                    .toEqual([1, 1]);
                for (const endpoint of [first, second]) {
                    const { stream, messages } = endpoint.chatBodies[0];
                    expect(stream).toBe(true);
                    expect(messages.map((m) => m.role)).toEqual(["system", "user"]);
                    expect(JSON.parse(String(messages[1].content))).toEqual({
                        问题: question,
                        候选回答: [],
                        参考资料: [],
                    });
                    const sent = JSON.stringify(messages);
                    expect(sent).not.toContain(history);
                    expect(sent).not.toContain(FIXTURE_MARKDOWN_CONTENT.split("\n")[0]);
                }
            } finally {
                first.release();
                second.release();
            }
            await choice.waitFor();
            await answers.filter({ hasText: rejectedText }).waitFor();
            parent = await choice.getAttribute("data-comparison-answer");
            expect(parent).toBeTruthy();
            expect(await answers.count()).toBe(2);
            expect(resources).toEqual([]);
        },
    );
    const before = await branch();
    expect(JSON.parse(String(before.summary_json))).toMatchObject({ text: summary });
    let readingTop = 0;
    const compareLong = answers.filter({ hasText: reply });
    const compareShort = answers.filter({ hasText: "signal-552" });
    if (selected === "review") {
        await runE2eStep("only the reviewed peer answer goes to the confirmed destination", async () => {
            const id = await compareShort.getAttribute("data-comparison-answer");
            await action(page, "compare-setup").click();
            await mode("review").click();
            await page.locator('[data-comparison-forward="' + id + '"]').click();
            await target(user.modelId).click();
            const summary = page.locator("[data-comparison-scope]");
            expect(await summary.innerText()).toContain(fixture.modelId);
            expect(await summary.innerText()).toContain("second-chat");
            const dispatch = page.waitForRequest((request) => request.method() === "POST" &&
                request.url().endsWith("/api/ai/tasks") && request.postDataJSON().kind === "comparison");
            const submit = action(page, "comparison-send");
            expect(await submit.getAttribute("data-agent-confirm")).toBeTruthy();
            await submit.scrollIntoViewIfNeeded();
            await shot(page, "compare-cross-review");
            await submit.press("Enter");
            const { payload } = (await dispatch).postDataJSON();
            expect(payload).toMatchObject({ mode: "review", allowForwarding: true,
                answers: [{ id }], targets: [{ modelPk: user.modelId }], sources: [] });
            await expect.poll(() => first.chatBodies.length).toBe(2);
            const sent = JSON.stringify(first.chatBodies[1].messages);
            expect(sent).toContain("signal-552");
            expect(sent).not.toContain(history);
            expect(sent).not.toContain(reply);
            expect(second.chatBodies).toHaveLength(1);
            expect(await branch()).toEqual(before);
            expect(resources).toEqual([]);
            await interactionRecord("C-review", { payload, calls: [first.chatBodies.length, second.chatBodies.length] });
        });
        return;
    }
    await runE2eStep("read, copy, swap answers and follow one link explicitly", async () => {
        const body = compareLong.locator("[data-comparison-body]");
        const longId = await compareLong.getAttribute("data-comparison-answer");
        const slot = await compareLong.locator("[data-ask-compare-slot]").getAttribute("data-ask-compare-slot");
        const choose = async (slot: string, id: string) => {
            await page.locator('[data-ask-compare-slot="' + slot + '"]').click();
            await page.locator('[data-ask-compare-select="' + id + '"]').click();
            await page.locator('[data-comparison-answer="' + id + '"] [data-ask-compare-slot="' + slot + '"]').waitFor();
        };
        await settlePresentation(page, body);
        expect(await answers.evaluateAll((cards) => cards.map((card) => {
            const nodes = [card.querySelector('[data-ask-action="compare-continue"]')!, card.querySelector('[data-ask-read-only] h2')!];
            return nodes.every((node) => {
                const r = node.getBoundingClientRect();
                return r.top >= 0 && r.bottom <= innerHeight && node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
            });
        }))).toEqual([true, true]);
        expect(await answers.locator("img,picture,source,svg image,iframe,object,video").count()).toBe(0);
        if (!peer) {
            await shot(page, "compare-receivers");
            const heading = body.getByRole("heading", { level: 2 }).first();
            const box = (await heading.boundingBox())!;
            await page.mouse.move(box.x + 2, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + 84, box.y + box.height / 2, { steps: 6 });
            await page.mouse.up();
            const selection = await page.evaluate(() => getSelection()?.toString());
            expect(selection?.trim()).toBeTruthy();
            await page.keyboard.press("ControlOrMeta+c");
            const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
            await expect.poll(clipboard).toBe(selection);
            await compareLong.locator('[data-ask-action="copy-comparison-answer"]').click();
            await expect.poll(clipboard).toContain(readSample.resources);
            expect(await clipboard()).toContain(readSample.long);
            await body.press("Home");
            await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0);
            await body.hover();
            await page.mouse.wheel(0, 307);
            await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
            readingTop = await body.evaluate((el) => el.scrollTop);
            expect(await compareShort.locator("[data-comparison-body]").evaluate((el) => el.scrollTop)).toBe(0);
            await choose(slot!, user.assistantMessageId);
            await choose(slot!, longId!);
            expect(await body.evaluate((el) => el.scrollTop)).toBe(readingTop);
            await page.setViewportSize({ width: 390, height: 844 });
            await expect.poll(() => answers.count()).toBe(1);
            if (slot !== "0") await choose("0", longId!);
            const narrowTop = await body.evaluate((el) => el.scrollTop);
            await choose("0", user.assistantMessageId);
            await choose("0", longId!);
            expect(await body.evaluate((el) => el.scrollTop)).toBe(narrowTop);
            await shot(page, "compare-receivers-390");
            await page.setViewportSize(viewport);
            await expect.poll(() => answers.count()).toBe(2);
            expect(resources).toEqual([]);
            const opened = page.context().waitForEvent("page");
            await body.locator('a[href="' + controlledLink + '"]').first().press("Enter");
            const tab = await opened;
            await tab.waitForURL(controlledLink);
            await tab.close();
            expect(resources.splice(0)).toEqual([controlledLink]);
        }
        await page.keyboard.press("Escape");
        await dialog(page).waitFor({ state: "hidden" });
        expect(await branch()).toEqual(before);
        expect(resources).toEqual([]);
        await compareAt(page);
        await compareShort.waitFor();
    });
    await runE2eStep(
        "decline forwarding and choose only one branch",
        async () => {
            const peerAnswer = await compareShort.getAttribute("data-comparison-answer");
            await action(page, "compare-setup").click();
            await mode("synthesis").click();
            await page.locator('[data-comparison-forward="' + peerAnswer + '"]').click();
            await target(user.modelId).click();
            expect(await action(page, "comparison-send").isEnabled()).toBe(true);
            expect(await action(page, "comparison-send").getAttribute("data-agent-confirm")).toBeTruthy();
            await action(page, "comparison-send").scrollIntoViewIfNeeded();
            if (!peer) await shot(page, "compare-forwarding");
            await mode("review").click();
            expect(await action(page, "comparison-send").isDisabled()).toBe(true);
            await action(page, "compare-read").click();
            await choice.locator('[data-ask-action="compare-continue"]').click();
            await page.locator('[data-answer-id="' + parent + '"]').waitFor();
            await page.locator('[data-ask-reading-leaf="' + parent + '"]').waitFor();
            await expect.poll(() => input(page).evaluate((el) => el === document.activeElement)).toBe(true);
            expect(first.chatBodies).toHaveLength(1);
            expect(second.chatBodies).toHaveLength(1);
            expect(await branch()).toEqual(before);
            expect(resources).toEqual([]);
            expect(requests).toEqual([]);
            await input(page).fill(text);
            if (!peer) {
                await selectSurvey(page, source);
                await shot(page, "compare-survey-preview");
                await closeContext(page);
                expect(await page.locator("[data-ask-range-summary]").innerText()).toContain(identitySample.source);
                expect(await branch()).toEqual(before);
                expect(requests.every((r) => r.url().endsWith(previewUrl))).toBe(true);
                await shot(page, "compare-current-branch");
            }
            const already = requests.length;
            await action(page, "send").click();
            await expect.poll(() => requests.some((r) => r.url().endsWith(chatUrl))).toBe(true);
            const flow = requests.slice(already);
            expect(flow.map((r) => new URL(r.url()).pathname)).toEqual([previewUrl, conversationUrl, previewUrl, chatUrl]);
            expect(flow[0].postDataJSON()).toMatchObject({ message: text, parentMessageId: parent,
                expectedBranchRevision: before.branch_revision, expectedRevision: before.revision,
                expectedActiveLeafMessageId: before.active_leaf_message_id, spaceId: space.id });
            expect(flow[1].postDataJSON()).toEqual({ activeLeafMessageId: parent, expectedBranchRevision: before.branch_revision, expectedRevision: before.revision });
            const planned = await previewResult(flow[0]);
            if (!peer) expect(await previewResult(requests[already - 1])).toEqual(planned);
            const actual = await previewResult(flow[2]);
            expect(planned).toEqual(actual);
            expect(actual.summary).not.toBe(true);
            expect(actual.problems).toEqual([]);
            if (!peer) expect(actual.references).toContainEqual(expect.objectContaining({ id: source.sourceId, versionId: source.versionId }));
            expect(flow[3].postDataJSON()).toMatchObject({ ...flow[2].postDataJSON(), previewId: actual.previewId,
                message: text, expectedActiveLeafMessageId: parent, parentMessageId: parent,
                expectedBranchRevision: Number(before.branch_revision) + 1, expectedRevision: before.revision });
            expect(await action(page, "approve-cost").count()).toBe(0);
            await expect.poll(() => chosen.chatBodies.filter((r) => r.stream).length).toBe(2);
            const sent = JSON.stringify(chosen.chatBodies.filter((r) => r.stream)[1].messages);
            expect(sent).toContain(selectedText);
            expect(sent).toContain(text);
            expect(sent).not.toContain(summary);
            expect(sent).not.toContain(rejectedText);
            if (!peer) expect(sent).toContain(material);
            expect(other.chatBodies).toHaveLength(1);
            if (!peer) await page.locator("[data-answer-id]").filter({ hasText: fixture.firstWords + reply }).waitFor();
            const after = await branch();
            expect(after.summary_json).toBeNull();
            expect(resources).toEqual([]);
            await interactionRecord("C-" + selected, {
                passiveResources: resources, activated: peer ? [] : [controlledLink], readingTop,
                bodyChecks: [planned, actual].map(({ previewId, recipient, model, summary, expectedCalls, problems }) =>
                    ({ previewId, recipient, model, summary, expectedCalls, problems })),
                before, after, flow: flow.map((request) => ({ endpoint: new URL(request.url()).pathname, ...request.postDataJSON() })),
                calls: [first.chatBodies.length, second.chatBodies.length],
            });
            await expect
                .poll(() =>
                    harness.app.store.nativeTransaction(
                        (db) =>
                            db
                                .prepare(
                                    "SELECT parent_message_id AS parent FROM ai_messages WHERE conversation_id=? AND content=?",
                                )
                                .get(
                                    user.conversationId,
                                    "follow-candidate-961",
                                )?.parent,
                    ),
                )
                .toBe(parent);
        },
    );
});

test("非活动分支直接发送在切换后断网，恢复的原稿必须重新核对", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "scope_direct_retry");
    await seedReading(harness, user);
    const { page } = await harness.newPage(options);
    const target = "coast-alternative";
    const text = "Which earlier readings should we keep?";
    await page.goto(harness.origin + "/ask/" + user.conversationId);
    await compareAt(page);
    await page.locator('[data-comparison-answer="' + target + '"] [data-ask-action="compare-continue"]').click();
    await page.locator('[data-ask-reading-leaf="' + target + '"]').waitFor();
    await input(page).fill(text);
    const checks: Request[] = [];
    const streams: Request[] = [];
    let switches = 0;
    page.on("request", request => {
        const path = new URL(request.url()).pathname;
        if (path === "/api/ai/context/preview") checks.push(request);
        if (path === "/api/ai/chat/stream") streams.push(request);
        if (path === "/api/ai/conversations/" + user.conversationId && request.method() === "PATCH") switches++;
    });
    await page.route("**/api/ai/chat/stream", route => route.abort("connectionreset"), { times: 1 });
    await action(page, "send").click();
    await action(page, "recheck-scope").waitFor();
    await expect.poll(() => input(page).inputValue()).toBe(text);
    expect(await action(page, "send").isDisabled()).toBe(true);
    expect(switches).toBe(1);
    expect(checks).toHaveLength(2);
    expect(streams).toHaveLength(1);
    expect(streams[0].postDataJSON()).toMatchObject({ previewId: (await previewResult(checks[1])).previewId, parentMessageId: target });
    expect(fake.chatBodies.filter(b => b.stream)).toHaveLength(0);
    await action(page, "recheck-scope").click();
    await dialog(page).locator('[data-ask-preview="ready"]').waitFor();
    const verified = await previewResult(checks.at(-1)!);
    await closeContext(page);
    await action(page, "send").click();
    await page.locator("[data-answer-id]").filter({ hasText: reply }).waitFor();
    expect(switches).toBe(1);
    expect(streams).toHaveLength(2);
    expect(streams[1].postDataJSON()).toMatchObject({ previewId: verified.previewId, parentMessageId: target, message: text });
    expect(fake.chatBodies.filter(b => b.stream)).toHaveLength(1);
    await interactionRecord("C-direct-retry", { switches, previews: checks.length, attempts: streams.length, upstream: 1 });
});

test.each(["active", "switch", "retry", "revisit", "restore"])("已核对整段对话后另一窗口追加内容，派发前须重新核对（%s）", async scenario => {
    const switching = scenario === "switch";
    const interrupted = scenario === "retry" || scenario === "revisit" || scenario === "restore";
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_live_reference");
    await seedReading(harness, user);
    const linked = "coast-previous";
    await harness.app.store.nativeTransaction(db => {
        db.prepare("INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES (?,?,?,?,?)")
            .run("past-note", linked, "user", "survey-approved-583", Date.now() - 80_000);
        db.prepare("UPDATE ai_conversations SET active_leaf_message_id=? WHERE id=?").run("past-note", linked);
    });
    const { page } = await harness.newPage(options);
    const peer = await harness.newPage(options);
    const path = "/api/ai/conversations/" + user.conversationId;
    const sent: string[] = [];
    const checks: Request[] = [];
    page.on("request", req => {
        const url = new URL(req.url()).pathname;
        if (url === "/api/ai/context/preview") checks.push(req);
        if (url === path && req.method() === "PATCH" || url === "/api/ai/chat/stream") sent.push(url);
    });
    const text = "Use the previous coastal observations";
    await page.goto(harness.origin + "/ask/" + user.conversationId);
    if (switching) {
        await compareAt(page);
        await page.locator('[data-comparison-answer="coast-alternative"] [data-ask-action="compare-continue"]').click();
        await page.locator('[data-ask-reading-leaf="coast-alternative"]').waitFor();
    }
    await input(page).fill(text);
    const attachment = page.locator(".ask-composer__attachment-chip").filter({ hasText: "scope-test-611.txt" });
    const files = [{ name: "scope-test-611.txt", data: "approved-reader-772" }];
    const restoring = Promise.withResolvers<void>();
    const finishRestore = Promise.withResolvers<void>();
    if (interrupted) {
        if (scenario === "restore") files.push({ name: "scope-tail-612.txt", data: "approved-reader-773" });
        await action(page, "add").click();
        const chooser = page.waitForEvent("filechooser");
        await action(page, "attach").click();
        await (await chooser).setFiles(files.map(({ name, data }) => ({ name, mimeType: "text/plain", buffer: Buffer.from(data) })));
        await attachment.waitFor();
        if (scenario === "restore") {
            await page.locator(".ask-composer__attachment-chip").filter({ hasText: files[1].name }).waitFor();
            // Hold the second real FileReader only on automatic restoration, never on selection.
            await page.exposeFunction("holdRestoredFile", () => {
                restoring.resolve();
                return finishRestore.promise;
            });
            await page.evaluate(name => {
                const read = FileReader.prototype.readAsArrayBuffer;
                FileReader.prototype.readAsArrayBuffer = function (file) {
                    if (!(file instanceof File) || file.name !== name) return read.call(this, file);
                    FileReader.prototype.readAsArrayBuffer = read;
                    const gate = globalThis as typeof globalThis & { holdRestoredFile(): Promise<void> };
                    void gate.holdRestoredFile().then(() => read.call(this, file));
                };
            }, files[1].name);
        }
    }
    await openContext(page);
    await action(page, "context-add").click();
    await action(page, "history-references").click();
    await page.locator('[data-ask-history-reference="' + linked + '"]').click();
    await dialog(page).locator('[data-ask-preview="ready"] [data-ask-context-entry="' + linked + '"]').waitFor();
    const reviewed = await previewResult(checks.at(-1)!);
    await closeContext(page);
    if (interrupted) {
        const pending = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        await page.route("**/api/ai/context/preview", async route => {
            pending.resolve();
            await release.promise;
            if (scenario === "retry") await route.abort("connectionreset");
            else await route.continue();
        }, { times: 1 });
        await action(page, "send").click();
        await pending.promise;
        try {
            if (scenario === "revisit" || scenario === "restore") {
                const refresh = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "GET");
                await page.locator('[data-ask-conversation="' + user.conversationId + '"][aria-current="page"]').click();
                expect((await refresh).ok()).toBe(true);
            }
            await settlePresentation(page);
        } finally {
            release.resolve();
        }
        await action(page, "recheck-scope").waitFor();
        await attachment.waitFor();
        expect(await input(page).inputValue()).toBe(text);
        expect(sent).toEqual([]);
    }
    const checkCount = checks.length;
    try {
        if (scenario === "restore") {
            await restoring.promise;
            await action(page, "recheck-scope").click();
            await dialog(page).locator('[data-ask-preview] [role="status"]').first().waitFor();
            expect(await action(page, "context-recheck").isDisabled()).toBe(true);
        }
        await peer.page.goto(harness.origin + "/ask/" + linked);
        await send(peer.page, "unreviewed-update-173");
        await peer.page.locator("[data-answer-id]").filter({ hasText: reply }).waitFor();
        await action(peer.page, "stop").waitFor({ state: "hidden" });
        await page.bringToFront();
        if (scenario === "restore") {
            expect(checks).toHaveLength(checkCount);
            expect(await action(page, "send").isDisabled()).toBe(true);
            expect(await dialog(page).locator('[data-ask-preview="ready"]').count()).toBe(0);
        }
    } finally {
        finishRestore.resolve();
    }
    if (interrupted) {
        if (scenario !== "restore") {
            expect(await action(page, "send").isDisabled()).toBe(true);
            await action(page, "recheck-scope").click();
        }
        await dialog(page).locator('[data-ask-preview="ready"] [data-ask-context-entry="' + linked + '"]').waitFor();
        expect(checks.at(-1)!.postDataJSON()).toMatchObject({
            message: text, attachments: files,
        });
        await closeContext(page);
    } else {
        await action(page, "send").click();
        await action(page, "recheck-scope").waitFor();
    }
    const current = await previewResult(checks.at(-1)!);
    expect(current.previewId).not.toBe(reviewed.previewId);
    expect(await input(page).inputValue()).toBe(text);
    expect(await action(page, "send").isDisabled()).toBe(!interrupted);
    expect(sent).toEqual([]);
    expect(fake.chatBodies.filter(b => b.stream)).toHaveLength(1);
    await shot(page, "range-live-" + scenario);
    await interactionRecord("C-live-" + scenario, {
        reviewed: reviewed.previewId, actual: current.previewId, writes: sent, retained: text,
    });
});

test.each(["summary-sse", "follow", "history", "space-refresh"])("核对后的外部变更必须在清空旧摘要前拦截（%s）", async scenario => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_dynamic_scope");
    await seedReading(harness, user);
    const spaces = new AiSpaceService(harness.app.store);
    const space = await spaces.create(user.id, { name: "Coast survey" });
    if (scenario === "history") await spaces.update(user.id, space.id, space.revision, { historySearch: true });
    const path = "/api/ai/conversations/" + user.conversationId;
    const peer = await harness.newPage(options);
    await peer.page.goto(harness.origin);
    const doc = scenario === "follow" ? await apiRequest<DocumentDto>(peer.page, "/api/documents", "POST", {
        title: "Reference 824", body: "approved-reading-041",
    }) : undefined;
    const linked = "coast-previous";
    const state = () => harness.app.store.nativeTransaction(db => db.prepare(
        "SELECT active_leaf_message_id, revision, branch_revision FROM ai_conversations WHERE id=?",
    ).get(user.conversationId)!);
    const initial = await state();
    await harness.app.store.nativeTransaction(db => {
        db.prepare("UPDATE ai_conversations SET space_id=? WHERE id IN (?,?)").run(space.id, user.conversationId, linked);
        if (scenario === "space-refresh") {
            db.prepare("INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES (?,?,?,?,?)")
                .run("coast-pin", linked, "user", "initial sample", Date.now() - 80_000);
            db.prepare("UPDATE ai_conversations SET active_leaf_message_id=? WHERE id=?").run("coast-pin", linked);
        }
        saveBackground(db, user.id, user.conversationId, {
            expectedRevision: Number(initial.revision), expectedBranchRevision: Number(initial.branch_revision),
            references: doc ? [{ type: "document", id: doc.id, policy: "follow" }]
                : scenario === "space-refresh" ? [{ type: "conversation", id: linked, policy: "follow" }] : [],
            summary: { text: "original-stage-542", throughId: user.assistantMessageId },
        }, Date.now());
    });
    const before = await state();
    const { page } = await harness.newPage(options);
    const writes: string[] = [];
    const checks: Request[] = [];
    page.on("request", req => {
        const pathname = new URL(req.url()).pathname;
        if (pathname === "/api/ai/context/preview") checks.push(req);
        if (pathname === path && req.method() === "PATCH" || pathname === "/api/ai/chat/stream") writes.push(pathname);
    });
    await page.goto(harness.origin + "/ask/" + user.conversationId);
    await compareAt(page);
    await page.locator('[data-comparison-answer="coast-alternative"] [data-ask-action="compare-continue"]').click();
    await page.locator('[data-ask-reading-leaf="coast-alternative"]').waitFor();
    const question = "northsignal55034";
    await input(page).fill(question);
    await openContext(page);
    await dialog(page).locator('[data-ask-preview="ready"]').waitFor();
    const planned = await previewResult(checks.at(-1)!);
    expect(planned.historyIds).toEqual([]);
    await closeContext(page);
    const count = checks.length;
    if (scenario === "summary-sse") {
        const pushed = page.waitForResponse(async r => new URL(r.url()).pathname === path && r.request().method() === "GET" &&
            (await r.json()).data?.conversation?.revision === Number(before.revision) + 1);
        await apiRequest(peer.page, path + "/context", "PATCH", {
            expectedRevision: before.revision, expectedBranchRevision: before.branch_revision,
            summary: { text: "updated-by-peer-956", throughId: user.assistantMessageId },
        });
        await pushed;
    } else if (doc) {
        expect(planned.references).toContainEqual(expect.objectContaining({ id: doc.id, version: doc.version }));
        await apiRequest(peer.page, "/api/documents/" + doc.id, "PATCH", {
            version: doc.version, body: "unreviewed-reading-373", origin: "manual",
        });
    } else {
        if (scenario === "space-refresh") {
            expect(planned.references).toContainEqual(expect.objectContaining({ id: linked }));
            const loaded = page.waitForResponse(r => new URL(r.url()).pathname === "/api/ai/spaces" && r.ok());
            await surveySource(peer.page, space.id, "independent observation 644");
            await loaded;
        }
        await peer.page.goto(harness.origin + "/ask/" + linked);
        await send(peer.page, question + " fresh report");
        await peer.page.locator("[data-answer-id]").filter({ hasText: reply }).waitFor();
        await action(peer.page, "stop").waitFor({ state: "hidden" });
    }
    await page.bringToFront();
    await settlePresentation(page);
    await action(page, "send").click();
    await action(page, "recheck-scope").waitFor();
    expect(await input(page).inputValue()).toBe(question);
    expect(writes).toEqual([]);
    const after = await state();
    expect(after.active_leaf_message_id).toBe(before.active_leaf_message_id);
    expect(after.branch_revision).toBe(before.branch_revision);
    // Invalidated summaries are redacted on read, not erased from storage.
    const saved = await apiRequest<{ summary: { text: string; valid: boolean } }>(peer.page, path + "/context");
    const stored = await harness.app.store.nativeTransaction(db => db.prepare(
        "SELECT json_extract(summary_json, '$.text') AS body FROM ai_conversation_contexts WHERE conversation_id=?",
    ).get(user.conversationId)!.body);
    expect(stored).toBe(scenario === "summary-sse" ? "updated-by-peer-956" : "original-stage-542");
    if (doc || scenario === "space-refresh") expect(saved.summary).toMatchObject({ text: "", valid: false });
    else expect(saved.summary.text).toBe(stored);
    let changed: ContextPreview | undefined;
    if (scenario !== "summary-sse") {
        expect(checks.length).toBe(count + 1);
        changed = await previewResult(checks.at(-1)!);
        expect(changed.previewId).not.toBe(planned.previewId);
        if (scenario === "history") expect(changed.historyIds.length).toBeGreaterThan(0);
        if (doc) expect(changed.references).toContainEqual(expect.objectContaining({ id: doc.id, version: doc.version + 1 }));
    }
    await interactionRecord("C-review-" + scenario, {
        before, after, writes, expected: planned.previewId, actual: changed?.previewId, stored, visible: saved.summary.valid,
    });
});

test.each(["source", "concurrent", "recipient", "recheck", "summary"])("版本冲突不派发，核对保留的问题与实际分支（%s）", async (scenario) => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "scope_" + scenario);
    await seedReading(harness, user);
    const space = await new AiSpaceService(harness.app.store).create(user.id, { name: "North coast" });
    const target = "coast-alternative";
    const other = "coast-third";
    await harness.app.store.nativeTransaction((db) => {
        db.prepare("UPDATE ai_conversations SET space_id=? WHERE id=?").run(space.id, user.conversationId);
        db.prepare(`INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,provider_id,model_id,created_at)
            SELECT ?,conversation_id,parent_message_id,role,?,provider_id,model_id,created_at+1 FROM ai_messages WHERE id=?`)
            .run(other, "third observation", target);
    });
    const { page } = await harness.newPage(options);
    const url = "/api/ai/conversations/" + user.conversationId;
    const branch = () => harness.app.store.nativeTransaction((db) => db.prepare(
        "SELECT active_leaf_message_id AS leaf, branch_revision AS revision FROM ai_conversations WHERE id=?",
    ).get(user.conversationId)!);
    const before = await branch();
    await page.goto(harness.origin + "/ask/" + user.conversationId);
    const oldText = "survey 013: first version 3829";
    const newText = "survey 013: revised 8527";
    const source = scenario === "source" ? await surveySource(page, space.id, oldText) : undefined;
    await compareAt(page);
    await page.locator('[data-comparison-answer="' + target + '"] [data-ask-action="compare-continue"]').click();
    await page.locator('[data-ask-reading-leaf="' + target + '"]').waitFor();
    const text = "survey 013, what needs to change?";
    await input(page).fill(text);
    if (source) await selectSurvey(page, source);
    else await openContext(page);
    await dialog(page).locator('[data-ask-preview="ready"]').waitFor();
    await closeContext(page);
    expect(await branch()).toEqual(before);
    let writes = 0;
    const sent: Request[] = [];
    page.on("request", (r) => {
        if (r.url().endsWith("/api/ai/chat/stream")) sent.push(r);
    });
    await page.route("**" + url, async (route) => {
        if (route.request().method() !== "PATCH") return route.continue();
        writes++;
        if (scenario === "summary") {
            await harness.app.store.nativeTransaction(db => {
                const current = db.prepare("SELECT revision, branch_revision FROM ai_conversations WHERE id=?").get(user.conversationId)!;
                saveBackground(db, user.id, user.conversationId, {
                    expectedRevision: Number(current.revision), expectedBranchRevision: Number(current.branch_revision),
                    summary: { text: "peer-stage-071", throughId: user.assistantMessageId },
                }, Date.now());
            });
        }
        if (scenario === "concurrent") {
            const result = await page.request.patch(harness.origin + url, {
                headers: { Origin: harness.origin },
                data: { expectedBranchRevision: before.revision, activeLeafMessageId: other },
            });
            expect(result.status()).toBe(200);
        }
        await route.continue();
    });
    if (source) {
        const current = await surveySource(page, space.id, newText, source);
        await action(page, "recheck-references").waitFor();
        expect(await action(page, "send").isDisabled()).toBe(true);
        expect(await branch()).toEqual(before);
        expect(sent).toEqual([]);
        await shot(page, "range-version-conflict");
        await action(page, "recheck-references").click();
        await page.locator('[data-ask-update-version="' + source.sourceId + '"]').click();
        await dialog(page).locator('[data-ask-preview="ready"] [data-ask-context-entry="' + source.sourceId + '"]').waitFor();
        await shot(page, "range-version-updated");
        await closeContext(page);
        expect(await input(page).inputValue()).toBe(text);
        await action(page, "send").click();
        await expect.poll(() => fake.chatBodies.filter((body) => body.stream).length).toBe(1);
        expect(writes).toBe(1);
        expect(sent).toHaveLength(1);
        expect(sent[0].postDataJSON().context.sources).toEqual([current]);
        const message = JSON.stringify(fake.chatBodies.find((body) => body.stream)!.messages);
        expect(message).toContain(newText);
        expect(message).not.toContain(oldText);
        await interactionRecord("C-source", { source, current, writes, calls: sent.length });
        return;
    }
    await page.route("**/api/ai/context/preview", async (route) => {
        if (route.request().postDataJSON().expectedActiveLeafMessageId === target) {
            if (scenario === "recipient") await harness.app.store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_providers SET name=? WHERE id=?").run("Renamed endpoint", user.providerId);
            });
            if (scenario === "recheck") return route.fulfill({ status: 409, json: { code: 409, message: "范围已变化" } });
        }
        await route.continue();
    });
    await action(page, "send").click();
    await action(page, "recheck-scope").waitFor();
    await expect.poll(() => input(page).inputValue()).toBe(text);
    expect(await action(page, "send").isDisabled()).toBe(true);
    const after = await branch();
    if (scenario === "summary") {
        expect(after).toEqual(before);
        const retained = await harness.app.store.nativeTransaction(db =>
            db.prepare("SELECT summary_json FROM ai_conversation_contexts WHERE conversation_id=?").get(user.conversationId)!.summary_json);
        expect(retained).toContain("peer-stage-071");
    } else expect(after).toEqual({ revision: Number(before.revision) + 1, leaf: scenario === "concurrent" ? other : target });
    expect(await page.locator("[data-ask-reading-leaf]").count()).toBe(scenario === "concurrent" || scenario === "summary" ? 1 : 0);
    expect(writes).toBe(1);
    expect(fake.chatBodies).toEqual([]);
    expect(sent).toEqual([]);
    await shot(page, "range-" + scenario);
    await interactionRecord("C-" + scenario, { before, after, writes, calls: sent.length, retained: await input(page).inputValue() });
});

test("本地资料研究只用选定版本，切走不关闭会话，报告自动落盘且可展开", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    const claim = "arrival confirmed";
    const material = "Train A77 arrives at 09:30.";
    const gate = Promise.withResolvers<void>();
    const researchModel = "gpt-4o";
    await using chat = await startFakeAiProvider(fixture);
    await using fake = await startFakeAiProvider({
        modelId: researchModel,
        apiRoot: identitySample.path,
        onChat: () => gate.promise,
        titleReply: JSON.stringify({
            analysis: [{ text: claim, refs: ["S1"] }],
            disputes: [],
            uncovered: "",
        }),
    });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, chat.origin, "ai_research_choice");
    // Make the current branch tall enough to scroll away from the newest message.
    await harness.app.store.nativeTransaction(db => db.prepare("UPDATE ai_messages SET content=? WHERE id=?")
        .run(readSample.long, user.assistantMessageId));
    const { page } = await harness.newPage({ ...options, viewport: { width: 640, height: 375 } });
    const configured = await configureResearch(page, harness.origin, fake.origin + identitySample.path, researchModel);
    expect(fake.chatBodies).toEqual([]);
    await page.setViewportSize(viewport);
    let researchId = "";
    const controls: { paused: boolean; revision: number; scope?: unknown }[] = [];
    const dispatches: { payload: { modelPk: string; sources: SourceSelection[]; web: boolean; pages: string[] } }[] = [];
    const steps: { plan?: unknown; pause?: unknown; stop?: unknown; report?: unknown; open?: unknown } = {};
    page.on("request", (req) => {
        const path = new URL(req.url()).pathname;
        if (req.method() !== "POST") return;
        if (path.startsWith("/api/ai/research/") && path.endsWith("/control")) controls.push(req.postDataJSON());
        if (path === "/api/ai/tasks" && req.postDataJSON().kind === "research") dispatches.push(req.postDataJSON());
    });
    const space = await new AiSpaceService(harness.app.store).create(user.id, {
        name: "Timetable",
    });
    const path = harness.origin + "/ask/" + user.conversationId;
    await page.goto(path);
    const add = async (title: string, text: string) => {
        const result = await apiRequest<{ versionId: string; taskId: string }>(
            page,
            "/api/ai/spaces/" + space.id + "/sources",
            "POST",
            { title, kind: "text", text },
        );
        await expect
            .poll(
                async () =>
                    (
                        await apiRequest<{ status: string }>(
                            page,
                            "/api/ai/tasks/" + result.taskId,
                        )
                    ).status,
            )
            .toBe("succeeded");
        return result.versionId;
    };
    const version = await add("Main line", material);
    await add("Not selected", "Train A77 PRIVATE-X42 arrives at 17:40.");
    const plan = page.locator('[data-ask-field="research-plan"]');
    await runE2eStep(
        "an empty plan blocks submission and unrelated evidence stays out",
        async () => {
            await action(page, "settings").click();
            await action(page, "research").click();
            const model = page.locator('[data-ask-field="research-model"]');
            await model.click();
            await page.getByRole("option").filter({ hasText: identitySample.provider }).click();
            await plan.fill("Train");
            await page
                .locator('[data-ask-source="' + version + '"]')
                .getByRole("checkbox")
                .click();
            await expect.poll(() => action(page, "research-submit").isEnabled()).toBe(true);
            await plan.fill("");
            expect(await action(page, "research-submit").isEnabled()).toBe(
                false,
            );
            expect(fake.chatBodies).toHaveLength(0);
            await plan.fill("Train A77");
            await page.setViewportSize({ width: 640, height: 375 });
            const form = await checkResearchFooter(page, "research-plan-short");
            expect(form.button.disabled).toBe(false);
            steps.plan = form;
            await page.setViewportSize(viewport);
            const closures: string[] = [];
            const cancellations: string[] = [];
            page.on("request", (request) => {
                if (request.method() === "POST" && /\/api\/ai\/tasks\/[^/]+\/cancel$/.test(request.url()))
                    cancellations.push(request.url());
                if (request.method() === "PATCH" && request.url().endsWith("/conversations/" + user.conversationId) &&
                    request.postDataJSON().closed) closures.push(request.url());
            });
            try {
                const created = page.waitForResponse(r => r.request().method() === "POST" &&
                    new URL(r.url()).pathname === "/api/ai/tasks" && r.request().postDataJSON().kind === "research");
                await action(page, "research-submit").click();
                researchId = (await (await created).json()).data.taskId;
                expect(researchId).toBeTruthy();
                await expect.poll(() => fake.chatBodies.length).toBe(1);
                expect(dispatches).toHaveLength(1);
                expect(dispatches[0].payload).toMatchObject({ modelPk: configured.modelPk,
                    sources: [{ versionId: version }], web: false, pages: [] });
                await page.keyboard.press("Escape");
                await dialog(page).waitFor({ state: "hidden" });
                const progress = page.locator('[data-research-progress="' + researchId + '"]');
                const control = (name: string) => progress.locator('[data-ask-action="research-' + name + '"]');
                await control("pause").waitFor();
                const root = page.locator('[data-ask-region="messages"]');
                await expect.poll(() => root.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
                await root.hover();
                await page.mouse.wheel(0, -8000);
                await expect.poll(() => root.evaluate(el => el.scrollTop)).toBeLessThan(50);
                steps.pause = await visibleAction(control("pause"));
                steps.stop = await visibleAction(control("stop"));
                expect(await action(page, "stop").count()).toBe(0);
                await shot(page, "research-scrolled");
                await control("pause").click();
                await control("resume").waitFor();
                const progressState = () => apiRequest<{ revision: number; evidenceCount: number; paused: boolean }>(
                    page, "/api/ai/research/" + researchId + "?view=progress");
                const paused = await progressState();
                expect(paused).toMatchObject({ paused: true, evidenceCount: 1 });
                await shot(page, "research-paused");
                await control("resume").press("Enter");
                await control("pause").waitFor();
                expect(await progressState()).toMatchObject({ paused: false, revision: paused.revision + 1, evidenceCount: 1 });
                expect(controls).toEqual([{ paused: true, revision: paused.revision - 1 }, { paused: false, revision: paused.revision }]);
                await control("stop").click();
                const confirmStop = page.getByRole("alertdialog");
                await confirmStop.locator('[data-slot="alert-dialog-cancel"]').click();
                await confirmStop.waitFor({ state: "hidden" });
                await control("stop").waitFor();
                await action(page, "new").filter({ visible: true }).first().click();
                await page.waitForURL(harness.origin + "/ask");
                await progress.waitFor({ state: "hidden" });
                await page.locator('[data-ask-conversation="' + user.conversationId + '"]').click();
                await page.waitForURL(path);
                await control("pause").waitFor();
                expect(closures).toEqual([]);
                expect(await progressState()).toMatchObject({ paused: false, evidenceCount: 1 });
                await shot(page, "research-returned");
                await visibleAction(control("details"));
                await control("details").click();
                await dialog(page).waitFor();
                await dialog(page).locator('[data-research-status="running"]').waitFor();
            } finally {
                gate.resolve();
            }
            await page.locator('[data-research-status="succeeded"]').waitFor();
            expect(cancellations).toEqual([]);
            expect(fake.chatBodies).toHaveLength(1);
            const sent = JSON.stringify(fake.chatBodies[0].messages);
            expect(sent).toContain(material);
            expect(sent).not.toContain("PRIVATE-X42");
            const usage = await dialog(page).locator("[data-research-scope]").innerText();
            expect(usage).toContain(identitySample.provider);
            expect(usage).not.toContain(user.providerId);
            expect(await dialog(page).locator("[data-research-summary]").innerText()).toContain(claim);
            expect(await dialog(page).locator("[data-research-gaps]").innerText()).toBeTruthy();
            expect(await action(page, "research-usage").evaluate(el => el.parentElement?.hasAttribute("open"))).toBe(false);
            steps.report = await visibleAction(action(page, "research-report"));
            await shot(page, "research-receipt");
            await dialog(page).locator("[data-research-evidence] summary").first().click();
            expect(await dialog(page).locator("[data-research-evidence]").innerText()).toContain(material);
            await action(page, "research-report").click();
            const report = dialog(page).locator('[data-research-report="' + researchId + '"]');
            await report.waitFor();
            expect(await report.innerText()).toContain(claim);
            await action(page, "research-usage").click();
            await action(page, "research-restart").scrollIntoViewIfNeeded();
            await visibleAction(action(page, "research-restart"));
            await shot(page, "research-report");
            steps.open = await visibleAction(action(page, "research-save"));
        },
    );
    await runE2eStep(
        "reopen the persisted report without a second dispatch or save",
        async () => {
            const reports = () => harness.app.store.nativeTransaction((db) =>
                db.prepare(`
                    SELECT r.task_id, r.message_id, m.id, m.content
                    FROM ai_research r
                    LEFT JOIN ai_messages m ON m.task_id = r.task_id
                        AND m.conversation_id = r.conversation_id AND m.role = 'assistant'
                    WHERE r.user_id = ? AND r.conversation_id = ?
                `).all(user.id, user.conversationId),
            );
            const saved = await reports();
            expect(saved).toHaveLength(1);
            const { task_id, message_id, id, content } = saved[0]!;
            expect(id).toEqual(expect.any(String));
            expect(message_id).toBe(id);
            expect(content).toContain(claim);
            const open = action(page, "research-save");
            expect(task_id).toBe(researchId);
            await open.click();
            const card = page.locator('[data-ask-report="' + task_id + '"]');
            const body = card.locator('[data-answer-id="' + id + '"]').getByText(claim, { exact: false });
            const expand = async () => {
                await card.waitFor();
                expect(await card.getAttribute("open")).toBeNull();
                expect(await body.isVisible()).toBe(false);
                await card.locator("summary").first().click();
                await body.waitFor();
            };
            await expand();
            await page.reload();
            await expand();
            expect(await reports()).toEqual(saved);
            await harness.app.store.nativeTransaction(db => redact(db, researchId));
            await page.reload();
            await expand();
            expect((await page.request.get(harness.origin + "/api/ai/research/" + researchId)).status()).toBe(404);
            await shot(page, "research-retained");
            await send(page, "Which track? follow-558");
            await expect.poll(() => chat.chatBodies.filter(b => b.stream).length).toBe(1);
            const follow = JSON.stringify(chat.chatBodies.find(b => b.stream)!.messages);
            expect(follow).toContain("follow-558");
            expect(follow).not.toContain(claim);
            expect(follow).not.toContain(material);
            expect(fake.chatBodies).toHaveLength(1);
            await interactionRecord("D-research", { configured, researchId, controls, steps,
                modelPk: dispatches[0].payload.modelPk, sources: dispatches[0].payload.sources,
                researchCalls: fake.chatBodies.length, reportMessage: message_id, afterRedaction: await body.innerText() });
        },
    );
});

test.each([false, true])("停止回执丢失后按原任务核实，终态不残留过期错误（迟到 %s）", async late => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_stop_receipt");
    const { page } = await harness.newPage(options);
    const release = fake.hold();
    const dropped = Promise.withResolvers<void>();
    try {
        await page.goto(harness.origin + "/ask/" + user.conversationId);
        const response = page.waitForResponse(r => new URL(r.url()).pathname === "/api/ai/chat/stream");
        await send(page, "hold this stream");
        const id = (await response).headers()["x-ai-task-id"];
        expect(id).toBeTruthy();
        const path = "/api/ai/tasks/" + id;
        const cancel = path + "/cancel";
        const issue = page.locator('[data-ask-notice="stop"]');
        const calls: string[] = [];
        const failure = page.waitForEvent("requestfailed", request => new URL(request.url()).pathname === cancel);
        await page.route("**" + cancel, async route => {
            calls.push(new URL(route.request().url()).pathname);
            if (late) {
                expect((await route.fetch()).ok()).toBe(true);
                await dropped.promise;
            }
            await route.abort("connectionreset");
        });
        await action(page, "stop").click();
        if (!late) {
            await issue.waitFor();
            await action(page, "verify-stop").click();
            // A second client stops the task; only the requesting tab loses its receipt.
            const peer = await page.request.post(harness.origin + cancel, { data: {}, headers: { Origin: harness.origin } });
            expect(peer.ok()).toBe(true);
        }
        await expect.poll(() => apiRequest(page, path)).toMatchObject({ status: "cancelled" });
        await action(page, "stop").waitFor({ state: "hidden" });
        dropped.resolve();
        await failure;
        await settlePresentation(page);
        await issue.waitFor({ state: "detached" });
        expect(calls).toEqual([cancel]);
        expect(await action(page, "verify-stop").count()).toBe(0);
        await interactionRecord("stop-" + (late ? "late" : "verified"), { calls, id, unresolved: await issue.count() });
    } finally {
        dropped.resolve();
        release();
    }
});

test("同一长段落继续流式追加时，保留已上滚到的行而非段首", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const paragraph = Array.from({ length: 88 }, (_, n) =>
        "第" + (n + 1) + "号观测点：塔脚连接件表面有盐渍，沿环廊复测时应保留相同参考位置。",
    ).join("");
    const tail = "后续检查已完成。".repeat(70);
    await using fake = await startFakeAiProvider({ ...fixture, firstWords: paragraph, lastWords: tail });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_text_anchor");
    const { page } = await harness.newPage({ ...options, viewport: { width: 390, height: 844 } });
    const release = fake.hold();
    try {
        await page.goto(harness.origin + "/ask/" + user.conversationId);
        await send(page, "Inspect all 88 coastal observation points");
        const viewport = page.locator('[data-ask-region="messages"]');
        const body = viewport.locator("p").filter({ hasText: paragraph.slice(-45) });
        await body.waitFor();
        const line = () => body.evaluate((el, index) => {
            const root = el.closest('[data-ask-region="messages"]')!;
            const range = document.createRange();
            range.setStart(el.firstChild!, index);
            range.collapse(true);
            const bounds = root.getBoundingClientRect();
            return { top: range.getBoundingClientRect().top - bounds.top,
                bottomGap: root.scrollHeight - root.clientHeight - root.scrollTop,
                paragraphTop: el.getBoundingClientRect().top - bounds.top };
        }, paragraph.indexOf("第43号"));
        await settlePresentation(page);
        await viewport.hover();
        await page.mouse.wheel(0, (await line()).top - 90);
        await expect.poll(async () => (await line()).top).toBeGreaterThan(0);
        await settlePresentation(page);
        const before = await line();
        expect(before.top).toBeLessThan(180);
        expect(before.paragraphTop).toBeLessThan(-500);
        expect(before.bottomGap).toBeGreaterThan(500);
        await shot(page, "read-same-paragraph-before");
        release();
        await body.filter({ hasText: tail }).waitFor();
        await action(page, "stop").waitFor({ state: "hidden" });
        await settlePresentation(page);
        const after = await line();
        expect(after.bottomGap).toBeGreaterThan(before.bottomGap);
        expect(Math.abs(after.top - before.top), JSON.stringify({ before, after })).toBeLessThanOrEqual(2);
        await shot(page, "read-same-paragraph-after");
        await interactionRecord("E-same-paragraph", { before, after });
    } finally {
        release();
    }
});

test("放大字体和缩短可用高度后，长代码流式增长保留阅读锚点并可复制 SVG 原文", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60" fill="#189"/><path d="M1 42L20 13L36 42L53 8L76 42L90 21L119 42" stroke="#fff" fill="none"/></svg>';
    const suffix = "survey-".repeat(40);
    await using fake = await startFakeAiProvider({ ...fixture,
        firstWords: "\x60\x60\x60js\nconst url = '",
        lastWords: suffix + "';\n\x60\x60\x60\n\n\x60\x60\x60svg\n" + svg + "\n\x60\x60\x60\n\n" + readSample.short,
    });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(harness, fake.origin, "ai_stream_reading");
    await seedReading(harness, user);
    const { page, context } = await harness.newPage({ ...options, hasTouch: true, viewport: { width: 390, height: 844 } });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: harness.origin });
    await enableImageTarget(harness, page, user.providerId, identitySample.imageId);
    const cdp = await context.newCDPSession(page);
    const release = fake.hold();
    try {
        await cdp.send("Page.setFontSizes", { fontSizes: { standard: 20, fixed: 18 } });
        await page.goto(harness.origin + "/ask/" + user.conversationId);
        const paragraph = page.locator('[data-answer-id="' + user.assistantMessageId + '"] p').first();
        expect(await paragraph.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBe(17.5);
        await action(page, "settings").tap();
        await action(page, "image-create").tap();
        const prompt = page.locator('[data-ask-field="image-prompt"]');
        await prompt.fill(imageSample.prompt);
        // A reduced viewport tests the layout, not OS-specific keyboard behavior.
        await page.setViewportSize({ width: 390, height: 524 });
        await settlePresentation(page);
        expect(await prompt.evaluate(el => document.activeElement === el)).toBe(true);
        await visibleAction(prompt);
        expect((await visibleAction(action(page, "image-submit"))).disabled).toBe(false);
        await shot(page, "large-type-short-input");
        await page.keyboard.press("Escape");
        await page.setViewportSize({ width: 390, height: 844 });
        await send(page, "Draw the wind distribution as inline code");
        const code = page.locator('[data-ask-overflow="code"]').filter({ hasText: "const url =" });
        await code.waitFor();
        await settlePresentation(page);
        expect(await code.getAttribute("data-overflow-right")).toBeNull();
        const title = page.locator('[data-answer-id="' + user.assistantMessageId + '"] h3').nth(2);
        await title.scrollIntoViewIfNeeded();
        const position = () => title.evaluate(el => el.getBoundingClientRect().top -
            el.closest('[data-ask-region="messages"]')!.getBoundingClientRect().top);
        await settlePresentation(page);
        const before = await position();
        await shot(page, "read-stream-initial");
        release();
        await code.locator("code").filter({ hasText: suffix }).waitFor();
        await expect.poll(() => code.getAttribute("data-overflow-right")).toBe("true");
        const svgMode = action(page, "svg-code");
        await svgMode.waitFor();
        await settlePresentation(page);
        const after = await position();
        expect(Math.abs(after - before)).toBeLessThanOrEqual(2);
        await shot(page, "read-stream-finished");
        await action(page, "jump-latest").tap();
        await svgMode.tap();
        const lastCode = page.locator('[data-ask-scroll="code"]').last();
        expect((await lastCode.innerText()).trim()).toBe(svg);
        await action(page, "wrap-code").last().tap();
        await expect.poll(() => lastCode.getAttribute("data-wrap")).toBe("true");
        expect(await lastCode.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await action(page, "copy-code").last().press("Enter");
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(svg);
        await shot(page, "read-svg-wrapped");
        await action(page, "svg-preview").tap();
        await page.locator('[data-answer-id] img[src^="blob:"]').evaluate((img: HTMLImageElement) => img.decode());
        expect(fake.chatBodies.filter(b => b.stream)).toHaveLength(1);
        await interactionRecord("E-stream", { before, after, copied: svg.length, overflow: await code.getAttribute("data-overflow-right") });
    } finally {
        release();
        await cdp.detach();
    }
});

test("会话地图跳到早期区段后，跳到最新跨过未载入区段且不更改续写位置", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    await using harness = await openE2eHarness();
    const user = await seedAiSessionUser(harness.app, "ai_long_reader", { plainAppearance: true });
    const tail = "FINAL-REPLY-382";
    const store = harness.app.store;
    await store.nativeTransaction((db) => {
        const insert = db.prepare(
            "INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,created_at) VALUES(?,?,?,?,?,?)",
        );
        let parent: string | null = null;
        for (let i = 0; i < 120; i++) {
            const id = "earlier-" + i;
            insert.run(id, user.conversationId, parent, i % 2 ? "assistant" : "user", "MARK-" + i, i + 1);
            parent = id;
        }
        db.prepare("UPDATE ai_messages SET parent_message_id=? WHERE id=?").run(parent, user.userMessageId);
        db.prepare("UPDATE ai_messages SET content=? WHERE id=?").run(tail, user.assistantMessageId);
    });
    const state = () => store.nativeTransaction((db) => db.prepare(
        "SELECT active_leaf_message_id,branch_revision FROM ai_conversations WHERE id=?",
    ).get(user.conversationId));
    const before = await state();
    const { page } = await harness.newPage({
        viewport: { width: 390, height: 844 }, reducedMotion: "reduce",
        storageState: await harness.sessionOf(user),
    });
    const last = page.locator('[data-message-id="' + user.assistantMessageId + '"]');
    await runE2eStep("navigate the map to a disconnected earlier window", async () => {
        await page.goto(harness.origin + "/ask/" + user.conversationId);
        await last.waitFor();
        await page.locator(".ask-header__map-trigger").click();
        await page.locator('[data-turn-id="earlier-0"]').click();
        await page.locator('[data-message-id="earlier-0"]').waitFor();
        await last.waitFor({ state: "detached" });
    });
    await runE2eStep("jump to the actual final answer without moving the continuation", async () => {
        await page.locator(".ask-jump-latest").click();
        await last.waitFor();
        await page.waitForFunction((id) => {
            const el = document.querySelector('[data-message-id="' + id + '"]');
            const box = el?.getBoundingClientRect();
            const composer = document.querySelector(".ask-composer__textarea");
            return box && composer && box.top > 0 && box.top < composer.getBoundingClientRect().top;
        }, user.assistantMessageId);
        expect(await last.textContent()).toContain(tail);
        expect(await state()).toEqual(before);
        await shot(page, "map-latest");
    });
});
