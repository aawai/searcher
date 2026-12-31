import type { DocumentDto } from "../../src/shared/documents.ts";
import type { ArtifactLink } from "../../src/shared/ai/artifacts.ts";
import type { TaskSnapshot } from "../../src/shared/ai/tasks.ts";
import sharp from "sharp";
import { AiBlobStore } from "../../src/internal/storage/binary-asset-store.ts";
import { seedImageGallery } from "../../src/testing/ai-gallery.ts";
import { createRandomId } from "../src/lib/random-id.ts";
import { AiSpaceService } from "../../src/features/ai/space-service.ts";
import { readLimits, updateLimits } from "../../src/features/ai/usage-ledger.ts";
import { aiModels, aiProviders } from "../../src/db/ai-schema.ts";
import { join } from "node:path";
import { startHttpServer } from "../../src/internal/fs/runtime.ts";
import type { Page } from "playwright";
import { expect, test } from "vitest";
import { encryptApiKey } from "../../src/features/ai/crypto.ts";
import {
    mockWebSearch,
    scopedEnv,
    startFakeAiProvider,
} from "./helpers/fake-ai.ts";
import {
    apiRequest,
    FIXTURE_MARKDOWN_CONTENT,
    openE2eHarness,
    seedAiSessionUser,
    seedSessionUser,
    type E2eHarness,
} from "./helpers/production-app.ts";
import { runE2eStep } from "./helpers/step.ts";
import { openNoteRows } from "./helpers/library.ts";
import { assertTouchSlot } from "./helpers/touch-target.ts";

const action = (page: Page, name: string) =>
    page.locator('[data-ask-action="' + name + '"]');
const input = (page: Page) => page.locator(".ask-composer__textarea");
const dialog = (page: Page) => page.getByRole("dialog");
const viewport = { width: 1440, height: 900 };
const reply = "receipt-728";
const fixture = {
    modelId: "mock-model-standard",
    firstWords: "local ",
    lastWords: reply,
};
async function setup(harness: E2eHarness, origin: string, username: string) {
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
async function send(page: Page, text: string) {
    await input(page).fill(text);
    await action(page, "send").click();
}
async function closed(page: Page, trigger: string) {
    await page.keyboard.press("Escape");
    await dialog(page).waitFor({ state: "hidden" });
    await page.waitForFunction(
        (name) =>
            document.activeElement?.getAttribute("data-ask-action") === name,
        trigger,
    );
}
async function openContext(page: Page) {
    const chip = page.locator(".ask-range-trigger");
    if (await chip.isVisible()) return chip.click();
    await action(page, "settings").click();
    await action(page, "context").click();
}
async function closeContext(page: Page) {
    await closed(page, await page.locator(".ask-range-trigger").count() ? "context" : "settings");
}
async function shot(page: Page, label: string) {
    const dir = process.env.E2E_EVIDENCE_DIR;
    if (dir)
        await page.screenshot({
            path: join(dir, "conversation-" + label + ".png"),
            animations: "disabled",
        });
}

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
            await shot(page, "recovered-draft");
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
        return path === "/tenant/v1/models"
            ? Response.json({ object: "list", data: [chat, draw, unknown].map((id) => id === chat && calls.length > 1 ? { id, streaming: true } : { id }) })
            : new Response(null, { status: 404 });
    }, { hostname: "127.0.0.1", port: 0 });
    try {
        await using harness = await openE2eHarness();
        const owner = await seedSessionUser(harness.app, { username: "provider_review", plainAppearance: true });
        const { page } = await harness.newPage({ storageState: await harness.sessionOf(owner),
            viewport: { width: 320, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
        const base = "http://127.0.0.1:" + server.port + "/tenant/v1";
        const providerAction = (name: string) => page.locator('[data-ai-action="' + name + '"]');
        const choice = (id: string, field: string) => page.locator(
            'section[aria-label="' + id + '"] [data-model-choice="' + field + '"]',
        );
        const row = (id: string) => page.locator(".ai-model-row").filter({
            has: page.getByText(id, { exact: true }),
        });
        const preferences = () => apiRequest<{ aiGenerationDefaults?: { tools?: unknown } }>(page, "/api/preferences");
        await page.goto(harness.origin + "/settings/ai");
        const defaults = (await preferences()).aiGenerationDefaults?.tools;
        await providerAction("add-provider").click();
        await page.locator("#ai-provider-name").fill("Test gateway");
        const address = page.locator("#ai-provider-base-url");
        const key = page.locator("#ai-api-key");
        await address.fill(base + "/old");
        await key.fill("sk-synthetic-previous");
        await address.fill(base);
        expect(await key.inputValue()).toBe("");
        await key.fill("sk-synthetic-fixture");
        expect(await page.locator("#ai-api-key-hint").textContent()).toContain(base);
        await page.locator(".ai-provider-form details > summary").click();
        expect(await page.locator("#ai-discovery-mode").count()).toBe(0);
        const protocol = page.locator("#ai-provider-protocol");
        for (const size of [{ width: 640, height: 375 }, { width: 320, height: 844 }]) {
            await page.setViewportSize(size);
            await protocol.scrollIntoViewIfNeeded();
            for (const control of [protocol, page.locator('.ai-provider-form button[type="submit"]')]) {
                expect(await control.evaluate((el) => {
                    const box = el.getBoundingClientRect();
                    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
                })).toBe(true);
            }
            await shot(page, "provider-advanced-" + size.width);
        }
        expect(calls).toEqual([]);
        await page.locator('.ai-provider-form button[type="submit"]').click();
        await choice(chat, "suggestions").waitFor();
        const directory = { path: "/tenant/v1/models", method: "GET", keySent: true };
        expect(calls).toEqual([directory]);
        expect(await choice(chat, "suggestions").getAttribute("aria-checked")).toBe("false");
        expect(await choice(draw, "imageGeneration").getAttribute("aria-checked")).toBe("false");
        expect(await choice(draw, "imageEditing").getAttribute("aria-checked")).toBe("false");
        await shot(page, "provider-review-320");
        await choice(chat, "suggestions").click();
        await choice(draw, "imageGeneration").click();
        expect(await choice(unknown, "imageGeneration").getAttribute("aria-checked")).toBe("false");
        await providerAction("apply-models").click();
        await row(chat).waitFor();
        await page.reload();
        await page.setViewportSize({ width: 640, height: 375 });
        const config = async (id: string, expected: Record<string, boolean>) => {
            await row(id).locator(".ai-model-config-btn").click();
            for (const [name, enabled] of Object.entries(expected)) {
                expect(await page.locator("#manual-" + name).getAttribute("aria-checked")).toBe(String(enabled));
            }
            if (id === chat) {
                expect(await page.locator("#ai-native-web-search-mode").textContent()).toContain("Responses");
                await shot(page, "provider-astra-short");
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
        await page.locator(".ai-provider-menu-btn").click();
        await providerAction("check-models").click();
        await providerAction("fetch-models").click();
        await choice(draw, "imageGeneration").waitFor();
        // e2e-copy-ok: unresolved streaming denial must remain visible without expanding the diff.
        const conflict = page.getByRole("status").filter({ hasText: "流式声明冲突" });
        await page.setViewportSize({ width: 360, height: 844 });
        await conflict.scrollIntoViewIfNeeded();
        expect(await conflict.evaluate(el => {
            const box = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        })).toBe(true);
        await shot(page, "provider-streaming-conflict");
        await page.keyboard.press("Escape");
        await page.locator(".ai-provider-dialog").waitFor({ state: "hidden" });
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
        const modelFits = () => page.locator(".ask-model-settings .ai-model-row").first().evaluate((row) => {
            const bounds = row.getBoundingClientRect();
            const identity = row.querySelector(".ai-model-identity")!.getBoundingClientRect();
            return identity.width > 100 && Array.from(row.querySelectorAll("button")).every((button) => {
                const control = button.getBoundingClientRect();
                return control.left >= bounds.left - 1 && control.right <= bounds.right + 1;
            });
        });
        await expect.poll(modelFits).toBe(true);
        await shot(page, "320-manage");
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
        const enabled = page.locator(".ask-model-settings .ai-model-row").getByRole("switch");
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

test("四种风格的浅深色、触控窄窗、减少动效与 Escape 焦点回收", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(
        harness,
        fake.origin,
        "ai_appearance",
    );
    for (const narrow of [false, true]) {
        const { page, context } = await harness.newPage({
            ...options,
            hasTouch: narrow,
            viewport: narrow ? { width: 390, height: 844 } : viewport,
            reducedMotion: narrow ? "reduce" : "no-preference",
        });
        for (const visualStyle of ["standard", "vivid", "pebble", "retro"]) {
            for (const theme of ["light", "dark"]) {
                const label = [
                    visualStyle,
                    theme,
                    narrow ? "narrow" : "desktop",
                ].join("-");
                await runE2eStep(label, async () => {
                    const saved = await context.request.patch(
                        harness.origin + "/api/preferences",
                        {
                            headers: { Origin: harness.origin },
                            data: {
                                visualStyle,
                                theme,
                                accent: "rose",
                                botanicalScene: null,
                            },
                        },
                    );
                    if (!saved.ok()) throw Error(await saved.text());
                    await page.goto(
                        harness.origin + "/ask/" + user.conversationId,
                    );
                    await page.waitForFunction(
                        ([style, mode]) => {
                            const data = document.documentElement.dataset;
                            return (
                                (data.visualStyle ?? "standard") === style &&
                                data.theme === mode
                            );
                        },
                        [visualStyle, theme],
                    );
                    await page
                        .locator(
                            '[data-message-id="' +
                                user.assistantMessageId +
                                '"]',
                        )
                        .waitFor();
                    await action(page, "settings").waitFor();
                    await page.evaluate(async () => {
                        await document.fonts.ready;
                    });
                    const rail = page.locator(".ask-composer__toolbar");
                    expect(
                        await rail.evaluate(
                            (el) => el.scrollWidth <= el.clientWidth + 1,
                        ),
                    ).toBe(true);
                    expect(await action(page, "context").count()).toBe(0);
                    if (narrow) {
                        for (const name of ["add", "web-search-toggle", "settings"])
                            await assertTouchSlot(action(page, name));
                        await action(page, "settings").tap();
                        await assertTouchSlot(action(page, "context"));
                        await action(page, "context").tap();
                    } else {
                        await action(page, "settings").press("Enter");
                        await action(page, "context").press("Enter");
                    }
                    await dialog(page)
                        .locator('[data-ask-preview="ready"]')
                        .waitFor();
                    expect(
                        await dialog(page).evaluate((el) => {
                            const b = el.getBoundingClientRect();
                            return (
                                b.left >= -1 &&
                                b.right <= innerWidth + 1 &&
                                b.top >= -1 &&
                                b.bottom <= innerHeight + 1 &&
                                el.scrollWidth <= el.clientWidth + 1
                            );
                        }),
                    ).toBe(true);
                    await shot(page, label + "-context");
                    await closeContext(page);
                    await shot(page, label);
                    await action(page, "settings").click();
                    if (narrow) await assertTouchSlot(action(page, "image-create"));
                    await action(page, "image-create").click();
                    await page.locator(".image-studio-card").getByRole("textbox")
                        .fill("valley watercolor");
                    expect(
                        await action(page, "image-submit").isDisabled(),
                    ).toBe(true);
                    await shot(page, label + "-image");
                    await page.keyboard.press("Escape");
                    await page.locator(".image-studio-card").waitFor({ state: "hidden" });
                    await page.waitForFunction(() => document.activeElement?.matches(".ask-composer__textarea"));
                });
            }
        }
    }
    expect(fake.chatBodies).toEqual([]);
});

async function enableImageTarget(harness: E2eHarness, page: Page, providerId: string) {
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

test("一键确认横竖双图，多主题下占位、侧栏与按日图库不遮挡内容", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", { keepExisting: true });
    const gate = Promise.withResolvers<void>();
    const requests: unknown[] = [];
    const aiBlobs = new AiBlobStore(":memory:");
    const image = await sharp({ create: { width: 384, height: 256, channels: 3, background: "#32745d" } }).png().toBuffer();
    await using fake = await startFakeAiProvider({
        ...fixture,
        toolCalls: [{ id: "two-wallpapers", name: "generate_image", arguments: {
            prompt: "Station at dawn", items: [
                { prompt: "Landscape at dawn", aspectRatio: "16:9" },
                { prompt: "Portrait at dawn", aspectRatio: "9:16" },
            ],
        } }],
        async images(request) {
            requests.push(await request.json());
            await gate.promise;
            return Response.json({ data: [{ b64_json: image.toString("base64") }] });
        },
    });
    await using harness = await openE2eHarness({ app: { aiBlobs } });
    const { user, options } = await setup(harness, fake.origin, "ai_image_matrix");
    const { page } = await harness.newPage(options);
    await enableImageTarget(harness, page, user.providerId);
    const space = await new AiSpaceService(harness.app.store).create(user.id, { name: "Illustrations" });
    await seedImageGallery(harness.app.store, aiBlobs, user.id, { id: user.providerId, name: "Gallery" }, space, 6);
    await harness.app.store.nativeTransaction((db) => {
        const date = new Date();
        const update = db.prepare("UPDATE ai_images SET created_at=?,prompt=? WHERE id=?");
        for (let i = 0; i < 6; i++) {
            if (i === 3) date.setDate(date.getDate() - 1);
            update.run(date.getTime() - i, "Lake " + (i + 1), "image-" + i);
        }
    });
    const path = harness.origin + "/ask/" + user.conversationId;
    try {
        await page.goto(path);
        await action(page, "settings").click();
        await page.locator('[data-ask-tool="images"]').click();
        await page.keyboard.press("Escape");
        await send(page, "PC and phone wallpapers");
        const confirm = page.locator('[data-ask-action="image-confirm"][data-agent-confirm]');
        await confirm.waitFor();
        expect(requests).toEqual([]);
        await confirm.click();
        await page.locator(".image-progress-pending").nth(1).waitFor();
        await expect.poll(() => requests.length).toBe(1);
        expect(await page.locator(".image-studio-card").count()).toBe(0);
        expect(await input(page).isVisible()).toBe(true);
        const modes = ["light", "dark", "high-contrast-light", "high-contrast-dark"];
        for (const narrow of [false, true]) {
            const device = await harness.newPage({ ...options, hasTouch: narrow,
                viewport: narrow ? { width: 390, height: 844 } : viewport,
                reducedMotion: narrow ? "reduce" : "no-preference" });
            const browser = device.page;
            for (const visualStyle of ["standard", "pebble", "vivid", "retro"]) {
                for (const theme of modes) {
                    const label = [visualStyle, theme, narrow ? "narrow" : "desktop"].join("-");
                    await runE2eStep(label + " image flow", async () => {
                        const saved = await device.context.request.patch(harness.origin + "/api/preferences", {
                            headers: { Origin: harness.origin }, data: { visualStyle, theme, accent: "rose", botanicalScene: null },
                        });
                        if (!saved.ok()) throw Error(await saved.text());
                        await browser.goto(path);
                        await browser.waitForFunction(([style, mode]) => {
                            const data = document.documentElement.dataset;
                            return (data.visualStyle ?? "standard") === style && data.theme === mode.split("-").at(-1) &&
                                (data.contrast === "more") === mode.startsWith("high-");
                        }, [visualStyle, theme]);
                        const pending = browser.locator(".image-progress-pending");
                        await pending.nth(1).waitFor();
                        await pending.first().scrollIntoViewIfNeeded();
                        await browser.evaluate(async () => { await document.fonts.ready; });
                        const animation = await pending.first().evaluate((item) => getComputedStyle(item).animationName);
                        if (narrow) expect(animation).toBe("none");
                        else if (!theme.startsWith("high-")) expect(animation).not.toBe("none");
                        expect(await browser.locator(".ask-thread__viewport").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
                        await shot(browser, label + "-pending");
                        if (narrow) await action(browser, "history").first().tap();
                        const sidebar = narrow ? browser.locator("[data-ask-drawer]") : browser;
                        const gallery = sidebar.locator(".ask-sidebar__nav-item");
                        const dot = sidebar.locator('.ask-sidebar__item.is-active[data-streaming="true"] .ask-sidebar__streaming-dot');
                        await dot.waitFor();
                        if (narrow || theme.startsWith("high-")) {
                            const status = await dot.evaluate((element) => ({
                                motion: getComputedStyle(element).animationName,
                                ink: getComputedStyle(element).backgroundColor,
                                row: getComputedStyle(element.parentElement!).backgroundColor,
                            }));
                            expect(status.motion).toBe("none");
                            expect(status.ink).not.toBe(status.row);
                        }
                        await gallery.waitFor();
                        if (narrow) await assertTouchSlot(gallery);
                        await shot(browser, label + "-sidebar");
                        if (label === "standard-light-desktop") {
                            await browser.locator(".ask-history-filter-trigger").click();
                            const select = browser.locator(".ask-history-filters select").first();
                            await select.selectOption("favorite");
                            expect(await select.isVisible()).toBe(true);
                            await select.selectOption("recent");
                            await browser.keyboard.press("Escape");
                        }
                        await gallery.click();
                        const wall = browser.locator(".image-gallery");
                        await wall.locator(".image-gallery__day").nth(1).waitFor();
                        expect(await wall.locator(".image-gallery__tile").count()).toBe(6);
                        expect(await wall.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
                        if (narrow) await assertTouchSlot(wall.locator(".image-gallery__header > .button--icon"));
                        await wall.locator("img").evaluateAll(async (images: HTMLImageElement[]) => {
                            await Promise.all(images.map((image) => image.decode()));
                        });
                        await shot(browser, label + "-gallery");
                        await browser.keyboard.press("Escape");
                        await wall.waitFor({ state: "hidden" });
                    });
                }
            }
            await device.context.close();
        }
    } finally {
        gate.resolve();
    }
    await page.locator(".image-studio-message img").nth(1).waitFor();
    expect(requests).toMatchObject([
        { prompt: "Landscape at dawn", size: "1536x1024" },
        { prompt: "Portrait at dawn", size: "1024x1536" },
    ]);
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
    await dialog(page).locator('button[type="submit"]').click();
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
        await preview.getByText(/15–21/).first().waitFor();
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
        await dialog(page).locator("textarea.artifact-body").fill(edited);
        await action(page, "preview-document").click();
        await dialog(page).locator(".artifact-preview").filter({ hasText: edited }).waitFor();
        await action(page, "append-document").click();
        await dialog(page).getByRole("radio").filter({ hasText: target.displayTitle }).click();
        await dialog(page).locator(".artifact-diff ins").filter({ hasText: edited }).waitFor();
        await dialog(page).locator('button[type="submit"]').click();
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

test("两个浏览器同时审阅：文档冲突不覆盖，重核对后只追加一次，撤销保留对端修改", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider(fixture);
    await using harness = await openE2eHarness();
    const { user, options } = await setup(
        harness,
        fake.origin,
        "ai_document_conflict",
    );
    const { page } = await harness.newPage(options);
    const peer = await harness.newPage(options);
    const path = harness.origin + "/ask/" + user.conversationId;
    const title = "Station log 977";
    const base = "Line 1";
    const local = "entry-local-728";
    const remote = "entry-peer-914";
    const accept = (tab: Page) => dialog(tab).locator('button[type="submit"]');
    await Promise.all([page.goto(path), peer.page.goto(path)]);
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
        await dialog(tab).locator("textarea.artifact-body").fill(draft);
        await action(tab, "preview-document").click();
        await dialog(tab)
            .locator(".artifact-preview")
            .filter({ hasText: draft })
            .waitFor();
        await action(tab, "append-document").click();
        await dialog(tab).getByRole("radio").filter({ hasText: title }).click();
        await dialog(tab)
            .locator(".artifact-diff ins")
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
            await action(page, "refresh-document").waitFor();
            expect(await accept(page).isEnabled()).toBe(false);
            expect((await current()).body).toContain(remote);
            expect((await current()).body).not.toContain(local);
            await shot(page, "document-conflict");
        },
    );
    await runE2eStep(
        "refresh diff, commit, replay, undo and reject",
        async () => {
            const before = await current();
            await action(page, "refresh-document").click();
            const diff = dialog(page).locator(".artifact-diff");
            await diff.filter({ hasText: remote }).waitFor();
            expect(await diff.textContent()).toContain(local);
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
        },
    );
});

test.each(["first", "Peer"])("跨服务商并行回答，拒绝综合不外发且只沿所选候选续写（%s）", async (selected) => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    await using first = await startFakeAiProvider(fixture);
    await using second = await startFakeAiProvider({
        modelId: "second-chat",
        firstWords: "peer ",
        lastWords: "signal-552",
    });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(
        harness,
        first.origin,
        "ai_compare_choice",
    );
    const question = "compare-question-812";
    const history = "private-history-894";
    await harness.app.store.nativeTransaction((db) => {
        const prior = createRandomId();
        db.prepare(
            "INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES(?,?,'user',?,1)",
        ).run(prior, user.conversationId, history);
        db.prepare(
            "UPDATE ai_messages SET content=?,parent_message_id=? WHERE id=?",
        ).run(question, prior, user.userMessageId);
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
            await action(page, "settings").click();
            await action(page, "compare").click();
            await mode("parallel").click();
            await target(user.modelId).click();
            await target(otherModel).click();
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
            expect(await answers.count()).toBe(3);
            if (!peer) await shot(page, "compare-receivers");
        },
    );
    await runE2eStep(
        "decline forwarding and choose only one branch",
        async () => {
            await mode("synthesis").click();
            await answers
                .filter({ hasText: "signal-552" })
                .getByRole("checkbox")
                .click();
            await target(user.modelId).click();
            expect(await action(page, "comparison-send").isEnabled()).toBe(true);
            expect(await action(page, "comparison-send").getAttribute("data-agent-confirm")).toBeTruthy();
            await mode("local").click();
            const branch = () => harness.app.store.nativeTransaction((db) => db.prepare(
                `SELECT c.active_leaf_message_id, c.branch_revision, c.updated_at, ctx.summary_json
                   FROM ai_conversations c LEFT JOIN ai_conversation_contexts ctx ON ctx.conversation_id=c.id
                  WHERE c.id=?`,
            ).get(user.conversationId));
            const before = await branch();
            await choice
                .locator('[data-ask-action="comparison-continue"]')
                .click();
            await page.locator('[data-answer-id="' + parent + '"]').waitFor();
            expect(first.chatBodies).toHaveLength(1);
            expect(second.chatBodies).toHaveLength(1);
            expect(await branch()).toEqual(before);
            await send(page, "follow-candidate-961");
            expect(await action(page, "approve-cost").count()).toBe(0);
            await expect
                .poll(() => chosen.chatBodies.filter((r) => r.stream).length)
                .toBe(2);
            const sent = JSON.stringify(
                chosen.chatBodies.filter((r) => r.stream)[1].messages,
            );
            expect(sent).toContain(selectedText);
            expect(sent).toContain("follow-candidate-961");
            expect(sent).not.toContain(rejectedText);
            expect(other.chatBodies).toHaveLength(1);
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

test("本地资料研究只用选定版本，切走不关闭会话，报告自动落盘且可展开", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-evolution-local", {
        keepExisting: true,
    });
    const claim = "arrival confirmed";
    const material = "Train A77 arrives at 09:30.";
    const gate = Promise.withResolvers<void>();
    await using fake = await startFakeAiProvider({
        ...fixture,
        onChat: () => gate.promise,
        titleReply: JSON.stringify({
            analysis: [{ text: claim, refs: ["S1"] }],
            disputes: [],
            uncovered: "",
        }),
    });
    await using harness = await openE2eHarness();
    const { user, options } = await setup(
        harness,
        fake.origin,
        "ai_research_choice",
    );
    const { page } = await harness.newPage(options);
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
            const closures: string[] = [];
            const cancellations: string[] = [];
            page.on("request", (request) => {
                if (request.method() === "POST" && /\/api\/ai\/tasks\/[^/]+\/cancel$/.test(request.url()))
                    cancellations.push(request.url());
                if (request.method() === "PATCH" && request.url().endsWith("/conversations/" + user.conversationId) &&
                    request.postDataJSON().closed) closures.push(request.url());
            });
            try {
                await action(page, "research-submit").click();
                await expect.poll(() => fake.chatBodies.length).toBe(1);
                await page.keyboard.press("Escape");
                await dialog(page).waitFor({ state: "hidden" });
                await page.locator(".research-progress").waitFor();
                await action(page, "stop").click();
                const confirmStop = page.getByRole("alertdialog");
                await confirmStop.locator('[data-slot="alert-dialog-cancel"]').click();
                await confirmStop.waitFor({ state: "hidden" });
                await action(page, "stop").waitFor();
                await action(page, "new").filter({ visible: true }).first().click();
                await page.waitForURL(harness.origin + "/ask");
                await page.locator('[data-ask-conversation="' + user.conversationId + '"]').click();
                await page.locator(".research-progress").waitFor();
                expect(closures).toEqual([]);
                await page.locator(".research-progress").getByRole("button").first().click();
                await dialog(page).waitFor();
            } finally {
                gate.resolve();
            }
            await page.locator('[data-research-status="succeeded"]').waitFor();
            expect(cancellations).toEqual([]);
            expect(fake.chatBodies).toHaveLength(1);
            const sent = JSON.stringify(fake.chatBodies[0].messages);
            expect(sent).toContain(material);
            expect(sent).not.toContain("PRIVATE-X42");
            const usage = await page.locator(".research-usage").innerText();
            expect(usage).toContain("Mock Stable Provider");
            expect(usage).not.toContain(user.providerId);
            await shot(page, "research-receipt");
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
            expect(await open.innerText()).toBe("打开报告");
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
            expect(fake.chatBodies).toHaveLength(1);
        },
    );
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
