import { join } from "node:path";
import { expect, test } from "vitest";
import type { Page } from "playwright";
import { encryptApiKey } from "../../src/features/ai/crypto.ts";
import { aiModels, aiProviders } from "../../src/db/ai-schema.ts";
import { scopedEnv, startFakeAiProvider } from "./helpers/fake-ai.ts";
import {
    apiJson,
    apiRequest,
    openE2eHarness,
    seedSessionUser,
} from "./helpers/production-app.ts";
import { runE2eStep } from "./helpers/step.ts";

// Minimal 1x1 transparent PNG for vision attachment tests.
const TINY_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
);

const chatMetadata = (now: number) => JSON.stringify({ fields: { chat: { value: true, source: "provider", version: "1", updatedAt: now } } });
const composerInput = (page: Page) => page.locator(".ask-composer__textarea");
const dialog = (page: Page) => page.getByRole("dialog");

async function capture(page: Page, name: string) {
    const dir = process.env.E2E_EVIDENCE_DIR;
    if (dir) await page.screenshot({ path: join(dir, `ai-${name}.png`), animations: "disabled" });
}

test("V01/V03/V04/V16: 空会话就地快速连接、推荐默认、手动兜底、拖图一键切换与容器宽度折叠", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-zero-config-e2e", {
        keepExisting: true,
    });

    await using mainFake = await startFakeAiProvider({
        models: ["gpt-3.5-turbo", "gpt-4o"],
        firstWords: "你好",
        lastWords: "零配置成功",
    });
    await using noCatalogFake = await startFakeAiProvider({
        modelsStatus: 404,
        firstWords: "私有",
        lastWords: "文本回复",
    });

    await using harness = await openE2eHarness();
    const user = await seedSessionUser(harness.app, {
        username: "zero_cfg_user",
        plainAppearance: true,
    });
    const { page } = await harness.newPage({
        storageState: await harness.sessionOf(user),
        viewport: { width: 1280, height: 860 },
    });

    await runE2eStep("V01: in-place quick connect picks recommended default and sends first turn with 0 modals", async () => {
        await page.goto(harness.origin + "/ask");
        await page.locator('[data-ask-action="quick-connect-provider"]').click();
        // Stays on /ask (no route jump to /settings)
        expect(new URL(page.url()).pathname).toBe("/ask");
        await dialog(page).locator("#ai-provider-preset").click();
        // e2e-copy-ok: preset selector option for custom compatible gateway
        await page.locator('[role="option"]').filter({ hasText: "自定义" }).click();
        await dialog(page).locator("#ai-provider-base-url").fill(mainFake.origin + "/v1");
        await dialog(page).locator("#ai-api-key").fill("sk-zero-cfg-main");
        await dialog(page).locator('button[type="submit"]').click();
        await dialog(page).waitFor({ state: "hidden" });

        await composerInput(page).waitFor({ state: "visible" });
        const modelTrigger = page.locator('[data-ask-action="model"]');
        await expect.poll(async () => (await modelTrigger.textContent()) ?? "").toContain("gpt-4o");

        await composerInput(page).fill("你好");
        await composerInput(page).press("Enter");
        expect(await page.locator('[data-ask-action="approve-cost"]').count()).toBe(0);
        // e2e-copy-ok: fake AI fixture streamed reply token
        await page.locator("[data-answer-id]").filter({ hasText: "零配置成功" }).first().waitFor();
        expect(mainFake.chatBodies.some((b) => b.stream)).toBe(true);
    });

    await runE2eStep("V03: missing /models catalog falls back inline via quick-connect to manual model ID", async () => {
        const manualUser = await seedSessionUser(harness.app, {
            username: "zero_cfg_manual",
            plainAppearance: true,
        });
        const manualCtx = await harness.newPage({
            storageState: await harness.sessionOf(manualUser),
            viewport: { width: 1280, height: 860 },
        });
        const manualPage = manualCtx.page;
        try {
            let submissions = 0;
            let manualSaves = 0;
            let readsAfterSave = 0;
            let failReads = true;
            await manualPage.route("**/api/ai/providers", async (route) => {
                if (route.request().method() === "POST") {
                    submissions++;
                    if (route.request().postDataJSON()?.manualModels) manualSaves++;
                }
                if (route.request().method() === "GET" && failReads) {
                    if (manualSaves) readsAfterSave++;
                    return route.fulfill({ status: 503, json: { error: "providers unavailable" } });
                }
                return route.continue();
            });
            // T01: trigger real 404 /models directly from quick-connect dialog on /ask.
            await manualPage.goto(harness.origin + "/ask");
            const retry = manualPage.locator('[data-ask-action="retry-base"]');
            await retry.waitFor();
            await manualPage.locator('[data-ask-action="quick-connect-provider"]').click();
            await dialog(manualPage).locator("#ai-provider-preset").click();
            // e2e-copy-ok: preset selector option for custom compatible gateway
            await manualPage.locator('[role="option"]').filter({ hasText: "自定义" }).click();
            await dialog(manualPage).locator("#ai-provider-base-url").fill(noCatalogFake.origin + "/v1");
            await dialog(manualPage).locator("#ai-api-key").fill("sk-private-manual");
            await dialog(manualPage).locator('button[type="submit"]').click();
            // Real 404 from /models surfaces error banner with inline manual fallback button.
            const manual = dialog(manualPage).locator('[role="alert"] [data-ai-action="manual-models"]');
            await manual.waitFor({ state: "visible" });
            expect(await dialog(manualPage).locator('[role="alert"][data-ai-risk="http"]').isVisible()).toBe(true);
            await manual.click();
            await dialog(manualPage).locator("#ai-manual-ids").fill("my-private-v1");
            // e2e-copy-ok: explicit a11y label for chat purpose checkbox of dynamic manual model ID
            await dialog(manualPage).locator('[aria-label="my-private-v1 对话"]').click();
            // e2e-copy-ok: submit button in ProviderModelReview manual mode
            await dialog(manualPage).locator("button").filter({ hasText: "添加并应用" }).click();
            await dialog(manualPage).waitFor({ state: "hidden" });
            await expect.poll(() => readsAfterSave).toBeGreaterThan(0);
            const beforeRetry = submissions;
            failReads = false;
            await retry.click();
            await retry.waitFor({ state: "hidden" });
            expect(submissions).toBe(beforeRetry);
            expect(manualSaves).toBe(1);

            const list = await apiRequest<Array<{ modelId: string; capabilityConfidence?: string }>>(
                manualPage,
                "/api/ai/models",
            );
            const priv = list.find((m) => m.modelId === "my-private-v1");
            expect(priv?.capabilityConfidence).toBe("tentative");

            await composerInput(manualPage).fill("private ping");
            await composerInput(manualPage).press("Enter");
            // e2e-copy-ok: fake AI fixture streamed reply token
            await manualPage.locator("[data-answer-id]").filter({ hasText: "文本回复" }).first().waitFor();
        } finally {
            await manualPage.close();
        }

        // Seed the same tentative private model on main user so V04 can verify one-click switch to gpt-4o.
        await apiRequest(page, "/api/ai/providers", "POST", {
            name: "PrivateNoCatalog",
            baseUrl: noCatalogFake.origin + "/v1",
            apiKey: "sk-private-manual",
            manualModels: [{ id: "my-private-v1", chat: true }],
            requestKey: "v04-manual-seed",
        });
        await page.reload();
        await page.locator('[data-ask-action="model"]').click();
        // e2e-copy-ok: model ID option from seeded private model
        await page.locator('[role="menuitemradio"]').filter({ hasText: "my-private-v1" }).click();
    });

    await runE2eStep("V04: image attachment is not pre-rejected; one-click switch preserves draft and clears notice", async () => {
        await composerInput(page).fill("请描述图片");
        await page.locator('[data-ask-action="add"]').click();
        const [chooser] = await Promise.all([
            page.waitForEvent("filechooser"),
            page.locator('[data-ask-action="attach"]').click(),
        ]);
        await chooser.setFiles({
            name: "dot.png",
            mimeType: "image/png",
            buffer: TINY_PNG,
        });
        const notice = page.locator('[data-ask-notice="capability-gap"]');
        await notice.waitFor({ state: "visible" });
        const switchBtn = page.locator('[data-ask-action="switch-capable-model"]');
        await switchBtn.click();
        await notice.waitFor({ state: "hidden" });
        expect(await composerInput(page).inputValue()).toBe("请描述图片");
        expect(await page.locator('[data-ask-action="model"]').textContent()).toContain("gpt-4o");
    });

    await runE2eStep("V16: zero bare <select>, light/dark readable, narrow add menu & Escape focus recovery", async () => {
        expect(await page.locator('select:not([data-slot="native-select"])').count()).toBe(0);
        for (const theme of ["light", "dark"] as const) {
            await page.evaluate((next) => {
                document.documentElement.dataset.theme = next;
            }, theme);
            await page.setViewportSize({ width: 1280, height: 860 });
            const add = page.locator('[data-ask-action="add"]');
            await add.waitFor();
            await page.setViewportSize({ width: 290, height: 740 });
            await add.click();
            await page.locator(".note-mention-popover__search-input").waitFor();
            await page.locator('[data-ask-action="attach"]').waitFor();
            await page.keyboard.press("Escape");
            await page.waitForFunction(() => document.activeElement?.matches('[data-ask-action="add"]'));
            const overflow = await page
                .locator(".ask-composer__toolbar")
                .evaluate((el) => el.scrollWidth - el.clientWidth);
            expect(overflow).toBeLessThanOrEqual(1);

            const settingsTrigger = page.locator('[data-ask-action="settings"]');
            await settingsTrigger.click();
            await page.locator(".ask-composer__settings-panel").waitFor();
            await page.keyboard.press("Escape");
            await page.locator(".ask-composer__settings-panel").waitFor({ state: "hidden" });
            await page.waitForFunction(() => document.activeElement?.matches('[data-ask-action="settings"]'));
        }
    });
});

test("V05: 联网开关连切 20 次与跨服务商/个人↔共享切换 0 弹窗", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-zero-config-e2e-v05", {
        keepExisting: true,
    });
    await using fakeA = await startFakeAiProvider({
        modelId: "gpt-4o",
        firstWords: "A-",
        lastWords: "ok",
        searchResults: [{ title: "Doc", url: "https://example.org/doc", content: "snippet" }],
    });
    await using fakeShared = await startFakeAiProvider({
        modelId: "gpt-4o",
        firstWords: "Shared-",
        lastWords: "ok",
    });
    await using fakeB = await startFakeAiProvider({
        modelId: "claude-sonnet-4-20250514",
        firstWords: "B-",
        lastWords: "ok",
    });
    await using harness = await openE2eHarness();
    const admin = await seedSessionUser(harness.app, {
        username: "v05_admin",
        role: "admin",
        plainAppearance: true,
    });
    const user = await seedSessionUser(harness.app, {
        username: "v05_user",
        plainAppearance: true,
    });
    const cipher = await encryptApiKey("sk-v05");
    const sharedCipher = await encryptApiKey("sk-v05-shared");
    await harness.app.store.run(async (db) => {
        const now = Date.now();
        await db.insert(aiProviders).values([
            {
                id: "p_a",
                ownerUserId: user.id,
                scope: "user",
                name: "PersonalA",
                baseUrl: fakeA.origin + "/v1",
                encryptedApiKey: cipher,
                discoveryMode: "auto",
                enabled: true,
                createdAt: now,
                updatedAt: now,
            },
            {
                id: "p_b",
                ownerUserId: user.id,
                scope: "user",
                name: "PersonalB",
                baseUrl: fakeB.origin + "/v1",
                encryptedApiKey: cipher,
                discoveryMode: "auto",
                enabled: true,
                createdAt: now,
                updatedAt: now,
            },
            {
                id: "p_shared",
                ownerUserId: null,
                scope: "system",
                name: "SharedSys",
                baseUrl: fakeShared.origin + "/v1",
                encryptedApiKey: sharedCipher,
                discoveryMode: "auto",
                enabled: true,
                createdAt: now,
                updatedAt: now,
            },
        ]);
        await db.insert(aiModels).values([
            {
                id: "m_a",
                providerId: "p_a",
                modelId: "gpt-4o",
                displayName: "ModelA",
                enabled: true,
                visibleToUsers: true,
                isDefault: true,
                supportsText: true,
                metadataJson: chatMetadata(now),
                supportsTools: true,
                supportsVision: true,
                supportsStreaming: true,
                updatedAt: now,
            },
            {
                id: "m_b",
                providerId: "p_b",
                modelId: "claude-sonnet-4-20250514",
                displayName: "ModelB",
                enabled: true,
                visibleToUsers: true,
                isDefault: false,
                supportsText: true,
                metadataJson: chatMetadata(now),
                supportsTools: true,
                supportsVision: true,
                supportsStreaming: true,
                updatedAt: now,
            },
            {
                id: "m_shared",
                providerId: "p_shared",
                modelId: "gpt-4o",
                displayName: "SharedModel",
                enabled: true,
                visibleToUsers: true,
                isDefault: false,
                supportsText: true,
                metadataJson: chatMetadata(now),
                supportsTools: true,
                supportsVision: true,
                supportsStreaming: true,
                updatedAt: now,
            },
        ]);
    });

    const { page: adminPage } = await harness.newPage({
        storageState: await harness.sessionOf(admin),
    });
    await adminPage.goto(harness.origin);
    await apiRequest(adminPage, "/api/ai/web-search", "PUT", {
        providerType: "searxng",
        enabled: true,
        baseUrl: fakeA.origin,
        preferNative: false,
    });
    await adminPage.close();

    const { page } = await harness.newPage({
        storageState: await harness.sessionOf(user),
        viewport: { width: 1280, height: 860 },
    });
    await page.goto(harness.origin + "/ask");
    const toggle = page.locator('[data-ask-action="web-search-toggle"]');
    await toggle.waitFor({ state: "visible" });
    await expect.poll(() => toggle.getAttribute("aria-disabled")).toBeNull();

    // Toggle web search 20 times: zero blocking confirmation dialogs
    for (let i = 1; i <= 20; i++) {
        await toggle.click();
        expect(await toggle.getAttribute("aria-pressed")).toBe(i % 2 === 1 ? "true" : "false");
        expect(await dialog(page).count()).toBe(0);
    }

    // Switch across personal A -> personal B -> shared with 0 modals
    await composerInput(page).fill("turn on A");
    await composerInput(page).press("Enter");
    await page.locator("[data-answer-id]").filter({ hasText: "A-ok" }).first().waitFor();

    await page.locator('[data-ask-action="model"]').click();
    // e2e-copy-ok: seeded model display name
    await page.locator('[role="menuitemradio"]').filter({ hasText: "ModelB" }).click();
    expect(await dialog(page).count()).toBe(0);
    await composerInput(page).fill("turn on B");
    await composerInput(page).press("Enter");
    await page.locator("[data-answer-id]").filter({ hasText: "B-ok" }).first().waitFor();

    await page.locator('[data-ask-action="model"]').click();
    // e2e-copy-ok: seeded shared model display name
    await page.locator('[role="menuitemradio"]').filter({ hasText: "SharedModel" }).click();
    expect(await dialog(page).count()).toBe(0);
    await composerInput(page).fill("turn on shared");
    await composerInput(page).press("Enter");
    await page.locator("[data-answer-id]").filter({ hasText: "Shared-ok" }).first().waitFor();
    expect(fakeShared.chatBodies).toHaveLength(1);
    expect(await harness.app.store.nativeTransaction((db) =>
        db.prepare(`SELECT provider_id, billing_scope FROM ai_task_attempts
            WHERE user_id=? AND dispatched_at IS NOT NULL ORDER BY dispatched_at, rowid`).all(user.id),
    )).toEqual([
        { provider_id: "p_a", billing_scope: "personal" },
        { provider_id: "p_b", billing_scope: "personal" },
        { provider_id: "p_shared", billing_scope: "shared" },
    ]);
});

test("V10/V11/V14/V15: 管理后台 /admin/ai、单用户覆盖、个人设置隔离、共享耗尽恢复与付费确认", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", "ai-zero-config-e2e-v10", {
        keepExisting: true,
    });
    await using fake = await startFakeAiProvider({
        modelId: "shared-model",
        firstWords: "shared-",
        lastWords: "ok",
    });
    await using harness = await openE2eHarness();
    const admin = await seedSessionUser(harness.app, {
        username: "v10_admin",
        role: "admin",
        plainAppearance: true,
    });
    const user = await seedSessionUser(harness.app, {
        username: "v10_user",
        plainAppearance: true,
    });
    const cipher = await encryptApiKey("sk-v10");
    await harness.app.store.nativeTransaction((db) => {
        const now = Date.now();
        // Legacy personal cost limit triggers one-time dismissible notice in user's AI settings
        db.prepare("INSERT INTO ai_usage_limits(scope,limits_json,revision) VALUES(?,?,2)").run(
            `user:${user.id}`,
            JSON.stringify({
                maxCalls: 10,
                maxImages: 1,
                maxDurationMs: 1000,
                maxCostMicros: 500,
                currency: "USD",
                maxConcurrent: 2,
                maxStorageBytes: 1048576,
            }),
        );
        db.prepare(
            "INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,discovery_mode,enabled,created_at,updated_at) VALUES(?,?, 'user','UserPersonal',?,?, 'auto',1,?,?)",
        ).run("p_personal", user.id, fake.origin + "/v1", cipher, now, now);
        db.prepare(
            "INSERT INTO ai_models(id,provider_id,model_id,display_name,enabled,visible_to_users,is_default,supports_text,supports_tools,supports_vision,supports_streaming,metadata_json,updated_at) VALUES('m_personal','p_personal','shared-model','MyPersonalModel',1,1,1,1,1,1,1,?,?)",
        ).run(chatMetadata(now), now);
        db.prepare(
            "INSERT INTO ai_providers(id,owner_user_id,scope,name,base_url,encrypted_api_key,discovery_mode,enabled,shared_usage_pending,created_at,updated_at) VALUES('p_sys',NULL,'system','SysShared',?,?, 'auto',1,1,?,?)",
        ).run(fake.origin + "/v1", cipher, now, now);
        db.prepare(
            "INSERT INTO ai_models(id,provider_id,model_id,display_name,enabled,visible_to_users,is_default,supports_text,supports_tools,supports_vision,supports_streaming,metadata_json,updated_at) VALUES('m_sys','p_sys','shared-model','SysHiddenModel',1,0,0,1,1,1,1,?,?)",
        ).run(chatMetadata(now), now);
    });

    const { page: adminPage } = await harness.newPage({
        storageState: await harness.sessionOf(admin),
        viewport: { width: 1280, height: 860 },
    });
    await runE2eStep("V10/V11: admin /admin/ai shows zero bare selects and supports user override dialog", async () => {
        await adminPage.goto(harness.origin + "/admin/ai");
        await adminPage.locator('[data-admin-ai-action="add-shared-provider"]').waitFor({ state: "visible" });
        expect(await adminPage.locator("select").count()).toBe(0);
        await capture(adminPage, "shared-admin");
        await adminPage.locator(".ai-model-config-btn").click();
        const alias = dialog(adminPage).locator("#ai-model-alias");
        await alias.waitFor();
        expect(await alias.isEditable()).toBe(true);
        await capture(adminPage, "shared-model-config");
        await adminPage.keyboard.press("Escape");
        await dialog(adminPage).waitFor({ state: "hidden" });

        await apiRequest(adminPage, "/api/ai/models/m_sys", "PATCH", {
            visibleToUsers: true,
        });
        // 1. Pre-approval ordinary interactive chat succeeds.
        const interactiveBefore = await apiJson<string>(adminPage, "/api/ai/chat/stream", "POST", {
            requestKey: "v15-interactive-before-approval",
            message: "interactive before approval",
            providerId: "p_sys",
            modelId: "shared-model",
        });
        expect(interactiveBefore.status).toBe(200);
        expect(String(interactiveBefore.data)).toContain("shared-");
        expect(String(interactiveBefore.data)).toContain("ok");

        // 2. Pre-approval background chat task is rejected with 403.
        expect(
            (await apiJson(adminPage, "/api/ai/tasks", "POST", {
                kind: "chat",
                requestKey: "v15-before-approval",
                payload: { message: "blocked background chat", providerId: "p_sys", modelId: "shared-model" },
            })).status,
        ).toBe(403);

        // 3. Admin approves shared usage and saves.
        await adminPage.locator("#provider-menu-p_sys").click();
        await adminPage.locator('[data-ai-action="edit-provider"]').click();
        const approval = dialog(adminPage).locator('[data-ai-action="approve-shared-usage"]');
        await approval.waitFor();
        expect(await approval.isChecked()).toBe(false);
        await approval.click();
        expect(await approval.isChecked()).toBe(true);
        await capture(adminPage, "shared-approval");
        await dialog(adminPage).locator('button[type="submit"]').click();
        await dialog(adminPage).waitFor({ state: "hidden" });
        const approvedProviders = await apiRequest<Array<{ id: string; sharedUsagePending?: boolean }>>(
            adminPage,
            "/api/ai/providers",
        );
        expect(approvedProviders.find((item) => item.id === "p_sys")?.sharedUsagePending).toBeFalsy();

        // 4. Reload confirms approval state persisted.
        await adminPage.reload();
        await adminPage.locator("#provider-menu-p_sys").click();
        await adminPage.locator('[data-ai-action="edit-provider"]').click();
        await dialog(adminPage).locator("#ai-provider-base-url").waitFor();
        expect(await dialog(adminPage).locator('[data-ai-action="approve-shared-usage"]').count()).toBe(0);
        await adminPage.keyboard.press("Escape");
        await dialog(adminPage).waitFor({ state: "hidden" });

        // 5. Resubmitting the same background chat task now dispatches and completes.
        const bgAfter = await apiJson<{ taskId: string; status: string }>(
            adminPage,
            "/api/ai/tasks",
            "POST",
            {
                kind: "chat",
                requestKey: "v15-after-approval",
                payload: { message: "approved background chat", providerId: "p_sys", modelId: "shared-model" },
            },
        );
        expect(bgAfter.status).toBe(200);
        expect(bgAfter.data.taskId).toBeTruthy();
        await expect
            .poll(async () => {
                const task = await apiRequest<{ status: string }>(
                    adminPage,
                    `/api/ai/tasks/${bgAfter.data.taskId}`,
                );
                return task.status;
            })
            .toBe("succeeded");

        // Set global shared cap to 3 calls/month (2 already consumed by admin pre/post-approval verification + 1 for v10_user turn 1)
        await apiRequest(adminPage, "/api/ai/usage/system", "PUT", {
            revision: 0,
            policy: { period: "month", timeZone: "UTC", maxCalls: 3 },
        });

        await adminPage.reload();
        // e2e-copy-ok: seeded username in admin user quota table
        const row = adminPage.locator("tr").filter({ hasText: "v10_user" });
        await row.waitFor({ state: "visible" });
        if (process.env.E2E_EVIDENCE_DIR) {
            await row.scrollIntoViewIfNeeded();
            await capture(adminPage, "shared-quotas");
        }
        // e2e-copy-ok: action button in admin user quota row
        await row.locator("button").filter({ hasText: "调整额度" }).click();
        await adminPage.locator('[data-admin-quota-action="save-user"]').waitFor({ state: "visible" });
        await capture(adminPage, "user-quota");
        // e2e-copy-ok: radio option for shared access
        await dialog(adminPage).locator('[role="radio"]').filter({ hasText: "允许" }).click();
        await adminPage.locator('[data-admin-quota-action="save-user"]').click();
        await dialog(adminPage).waitFor({ state: "hidden" });
    });
    await adminPage.close();

    const { page: userPage } = await harness.newPage({
        storageState: await harness.sessionOf(user),
        viewport: { width: 1280, height: 860 },
    });
    await runE2eStep("V10/V15: regular user settings isolate personal vs shared and dismiss legacy notice once", async () => {
        await userPage.goto(harness.origin + "/settings/ai");
        const usageWrite = await apiJson(userPage, "/api/ai/usage", "PUT", { maxCalls: 999 });
        expect(usageWrite.status).toBe(403);
        const notice = userPage.locator('[data-ai-notice="legacy-personal-cost-limit"]');
        await notice.waitFor({ state: "visible" });
        // e2e-copy-ok: dismiss button accessible name
        await notice.locator('[aria-label="关闭提示"]').click();
        await notice.waitFor({ state: "hidden" });
        await userPage.reload();
        await userPage.locator("main").waitFor({ state: "visible" });
        expect(await notice.count()).toBe(0);
    });

    await runE2eStep("V14: shared quota exhaustion surfaces clear message; personal model keeps working", async () => {
        await userPage.goto(harness.origin + "/ask");
        await userPage.locator('[data-ask-action="model"]').click();
        // e2e-copy-ok: seeded shared model display name
        await userPage.locator('[role="menuitemradio"]').filter({ hasText: "SysHiddenModel" }).click();
        await composerInput(userPage).fill("shared turn 1");
        await composerInput(userPage).press("Enter");
        const firstAnswer = userPage.locator("[data-answer-id]").filter({ hasText: "shared-ok" }).first();
        await firstAnswer.waitFor();
        const parent = await firstAnswer.getAttribute("data-answer-id");
        expect(parent).toBeTruthy();

        await composerInput(userPage).fill("shared turn 2");
        await composerInput(userPage).press("Enter");
        // e2e-copy-ok: shared quota exhaustion guidance contract
        await userPage.locator('[role="alert"]').filter({ hasText: /已超限/ }).first().waitFor();

        // Switch back to personal model: succeeds immediately
        await userPage.locator('[data-ask-action="model"]').click();
        // e2e-copy-ok: seeded personal model display name
        await userPage.locator('[role="menuitemradio"]').filter({ hasText: "MyPersonalModel" }).click();
        await composerInput(userPage).fill("personal turn ok");
        await userPage.locator('[data-ask-action="send"]:enabled:not([data-empty])').waitFor();
        // Auto-following a failed reply must not require a manual branch reset.
        expect(await userPage.locator('[data-ask-action="return-branch"]').count()).toBe(0);
        const dispatch = userPage.waitForRequest("**/api/ai/chat/stream");
        await composerInput(userPage).press("Enter");
        expect((await dispatch).postDataJSON()).toMatchObject({
            message: "personal turn ok", providerId: "p_personal",
            parentMessageId: parent, expectedActiveLeafMessageId: parent,
        });
        // e2e-copy-ok: fake AI fixture streamed reply token
        await userPage.locator("[data-answer-id]").filter({ hasText: "shared-ok" }).nth(1).waitFor();
    });
});
