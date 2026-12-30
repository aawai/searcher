import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { closeLibrary, openNoteRows, switchDocumentMode } from "./helpers/library.ts";
import { scopedEnv } from "./helpers/fake-ai.ts";
import { openDocumentPage } from "./helpers/documents.ts";
import { apiRequest, openAuthenticatedPage, openE2eHarness } from "./helpers/production-app.ts";

const ENCRYPTION_KEY = "documents-lock-e2e-key";
const LOCK_PASSWORD = "e2e-lock-password";

const ONE_PIXEL_PNG = Uint8Array.from(
    atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    ),
    (ch) => ch.charCodeAt(0),
);

test.each(["without SSE", "before the POST response", "after a failed grant check", "during a failed idle-policy retry"])("lock response revokes a pinned card, snapshot and on-leave grant %s", async (order) => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "pin_lock_race", ({ note }) =>
        note({ title: "Pinned Plan", body: "BeforeLock3999", isHomeFixed: true })
    );
    const { page, fixture } = session;
    const path = "/api/documents/" + fixture.id;
    const idle = order === "during a failed idle-policy retry";
    await apiRequest(page, "/api/documents/lock/setup", "POST", {
        password: LOCK_PASSWORD, autoLockPolicy: idle ? "idle_5m" : "on_leave", unlockSession: false,
    });
    const sseFirst = order === "before the POST response";
    if (!sseFirst) await page.route("**/api/documents/events", (route) => route.abort());
    const connected = sseFirst
        ? page.waitForResponse((response) => new URL(response.url()).pathname === "/api/documents/events" && response.ok())
        : undefined;
    await page.reload();
    await connected;
    const card = page.locator(".home-masthead__entry").filter({ hasText: fixture.title! });
    const checkCache = (present: boolean) => page.waitForFunction(
        async ({ id, present }) => {
            if (!(await indexedDB.databases()).some((db) => db.name === "searcher-offline-snapshots")) return false;
            return new Promise<boolean>((resolve, reject) => {
                const request = indexedDB.open("searcher-offline-snapshots");
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    const db = request.result;
                    const all = db.transaction("snapshots").objectStore("snapshots").getAll();
                    all.onerror = () => reject(all.error);
                    all.onsuccess = () => {
                        const notes = all.result.find((entry) => entry.key === "home-notes");
                        resolve(notes?.data.some((note: { id: string }) => note.id === id) === present);
                    };
                    db.close();
                };
            });
        },
        { id: fixture.id, present },
    );
    await card.waitFor();
    await checkCache(true);
    await card.click();
    await page.locator(".document-editor-container .ProseMirror").waitFor();
    const release = Promise.withResolvers<void>();
    if (sseFirst) {
        await page.route("**" + path + "/lock", async (route) => {
            const response = await route.fetch();
            await release.promise;
            await route.fulfill({ response });
        });
    }
    await page.route("**" + path, async (route) => {
        if (route.request().method() === "GET") await release.promise;
        await route.continue();
    });
    await page.route("**/api/documents?scope=home&*", (route) => route.abort());
    try {
        await page.locator('[data-notes-action="more"]').click();
        await page.locator('[data-doc-action="lock"]').click();
        const dialog = page.locator('[data-doc-lock-dialog="lock"]');
        await dialog.locator('[data-doc-lock-input="password"]').fill(LOCK_PASSWORD);
        const reload = page.waitForRequest((req) => req.method() === "GET" && new URL(req.url()).pathname === path);
        await dialog.locator('[data-doc-lock-action="confirm"]').click();
        await dialog.waitFor({ state: "hidden" });
        await reload;
        const status = () => apiRequest<{ unlocked: boolean; unlockedDocumentId?: string }>(
            page, "/api/documents/lock/status", "GET",
        );
        assertEquals((await status()).unlocked, true);
        if (!idle) assertEquals((await status()).unlockedDocumentId, fixture.id);
        if (idle || order === "after a failed grant check") {
            await page.route("**/api/documents/lock/status", (route) => route.abort(), { times: 1 });
            await page.locator('[data-library] [data-window-action="close"]').click();
            const retry = page.locator('[data-doc-action="retry-lock"]');
            await retry.waitFor();
            assertEquals((await status()).unlocked, true);
            if (idle) {
                const started = Promise.withResolvers<void>();
                const fail = Promise.withResolvers<void>();
                await page.route("**/api/documents/lock/relock", async (route) => {
                    started.resolve();
                    await fail.promise;
                    await route.abort();
                }, { times: 1 });
                try {
                    await retry.click();
                    await started.promise;
                    const loaded = page.waitForResponse((response) =>
                        new URL(response.url()).pathname === path && response.request().method() === "GET");
                    release.resolve();
                    await (await loaded).finished();
                    await page.evaluate(() => new Promise<void>((done) =>
                        requestAnimationFrame(() => requestAnimationFrame(() => done()))));
                    assertEquals(await page.locator('[data-notes-field="title"]').count(), 0);
                } finally {
                    fail.resolve();
                }
                // The failed POST leaves a valid grant; reopen only after a fresh read.
                await page.locator('[data-doc-action="relock"]').waitFor();
                assertEquals((await status()).unlocked, true);
            }
            await retry.click();
            await retry.waitFor({ state: "detached" });
            assertEquals((await status()).unlocked, false);
        }
        await closeLibrary(page);
        assertEquals((await status()).unlocked, false);
        await card.waitFor({ state: "detached" });
        await checkCache(false);
    } finally {
        release.resolve();
    }
});

test.each(["editor", "sidebar", "relocked"])("permanent unlock revalidates the editor without SSE (%s)", async (entry) => {
    const relocked = entry === "relocked";
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "task_lock_bridge", ({ note }) =>
        note({ title: "Task plan", body: "- [ ] AfterUnlock3999" })
    );
    const { page, fixture } = session;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route("**/api/documents/events", (route) => route.abort());
    await page.reload();
    const panel = await openNoteRows(page);
    await panel.locator('[data-document-id="' + fixture.id + '"] h4 button').click();
    const more = page.locator('[data-notes-action="more"]');
    await more.click();
    await page.locator('[data-doc-action="lock"]').click();
    const lock = page.locator('[data-doc-lock-dialog="lock"]');
    await lock.locator('[data-doc-lock-input="new-password"]').fill(LOCK_PASSWORD);
    await lock.locator('[data-doc-lock-input="confirm-password"]').fill(LOCK_PASSWORD);
    await lock.locator('[data-doc-lock-action="confirm"]').click();
    const relock = page.locator('[data-doc-action="relock"]');
    await relock.waitFor();
    if (entry === "sidebar") {
        await panel.locator('[data-document-id="' + fixture.id + '"] .documents-row-action').click();
    } else await more.click();
    await page.locator('[data-doc-action="unlock-permanent"]').click();
    if (relocked) {
        const path = "/api/documents/" + fixture.id + "/lock";
        await page.route("**" + path, async (route) => {
            const response = await route.fetch();
            await apiRequest(page, path, "POST", { password: LOCK_PASSWORD });
            await apiRequest(page, "/api/documents/lock/relock", "POST");
            await route.fulfill({ response });
        }, { times: 1 });
    }
    await page.locator('[data-doc-lock-dialog="unlock-permanent"] [data-doc-lock-action="confirm"]').click();
    if (relocked) {
        await page.locator('[data-doc-lock-gate="true"]').waitFor();
        assertEquals(await page.locator(".document-editor-container .ProseMirror").count(), 0);
        assertEquals(await page.locator('[data-notes-field="title"]').count(), 0);
        return;
    }
    await relock.waitFor({ state: "hidden" });
    await more.click();
    // e2e-copy-ok: unlocking must expose the pin action, not the inverse unpin action.
    await page.getByRole("menuitem", { name: "固定到首页", exact: true }).click();
    await page.locator("[data-masthead-tasks]").getByRole("checkbox", { name: "AfterUnlock3999" }).click();
    await page.locator('.document-editor-container .ProseMirror li[data-item-type="task"][data-checked="true"]')
        .waitFor({ state: "attached" });
});

test("first creation keeps an unsent AI instruction attached to the same editor", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openAuthenticatedPage(harness, {
        username: "first_ai_input",
        withAiFixture: true,
        plainAppearance: true,
        contextOptions: { viewport: { width: 1440, height: 900 } },
    });
    const { page } = session;
    const panel = await openNoteRows(page);
    await panel.locator('[data-notes-sidebar] [data-notes-action="create"]').click();
    await switchDocumentMode(page, "source");
    const release = Promise.withResolvers<void>();
    await page.route("**/api/documents", async (route) => {
        if (route.request().method() === "POST") await release.promise;
        await route.continue();
    });
    const created = page.waitForResponse((r) =>
        r.request().method() === "POST" && new URL(r.url()).pathname === "/api/documents"
    );
    const body = "First unsent text";
    const draft = "Rewrite only the ending";
    const instruction = page.locator(".editor-ai-assist__custom-input");
    try {
        await page.locator('[data-notes-field="source"]').fill(body);
        await page.locator(".editor-ai-assist__trigger").click();
        await instruction.fill(draft);
    } finally {
        release.resolve();
    }
    const doc = (await (await created).json()).data;
    await page.locator('.document-save-status[data-status="saved"]').waitFor();
    assertEquals(await instruction.inputValue(), draft);
    await instruction.press("Enter");
    await page.locator('[data-editor-ai-confirm="send"]').waitFor();
    const saved = await apiRequest<{ body: string; version: number }>(page, "/api/documents/" + doc.id);
    assertEquals([saved.body, saved.version], [body, 1]);
});

test("a pending draft and a dismissed conflict both hide header and selection AI actions", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openAuthenticatedPage(harness, {
        username: "draft_ai_guard",
        withAiFixture: true,
        plainAppearance: true,
        contextOptions: { viewport: { width: 1440, height: 900 } },
    });
    const { page } = session;
    const doc = await apiRequest<{ id: string; version: number }>(
        page, "/api/documents", "POST", { title: "AI availability", body: "Initial selection" },
    );
    const path = "/api/documents/" + doc.id;
    await page.route("**/api/documents/events", (route) => route.abort());
    const open = async () => {
        await page.reload();
        const panel = await openNoteRows(page);
        await panel.locator('[data-document-id="' + doc.id + '"] h4 button').click();
    };
    const header = page.locator(".editor-ai-assist__trigger");
    const checkSelection = async (available: boolean) => {
        await page.locator(".document-editor-container .ProseMirror p").first().click();
        await page.keyboard.press("Control+a");
        const toolbar = page.locator(".editor-selection-toolbar");
        await toolbar.waitFor();
        assertEquals(await toolbar.getByRole("button", { name: /AI/ }).count(), Number(available));
        assertEquals(await header.count(), Number(available));
        await page.keyboard.press("ArrowLeft");
    };
    await open();
    await header.waitFor();
    await checkSelection(true);
    await switchDocumentMode(page, "source");
    await page.route("**" + path, (route) => route.abort());
    const source = page.locator('[data-notes-field="source"]');
    await source.fill("Unpublished selection");
    await source.blur();
    await page.locator('.document-save-status[data-status="error"]').waitFor();
    await page.unroute("**" + path);
    await apiRequest(page, path, "PATCH", { version: doc.version, body: "Remote selection", origin: "manual" });
    await open();
    const offer = page.locator(".document-draft-offer-banner");
    await offer.waitFor();
    await switchDocumentMode(page, "continuous");
    await checkSelection(false);
    // e2e-copy-ok: recovering this stale draft must open the conflict choice.
    await offer.getByRole("button", { name: "恢复", exact: true }).click();
    await page.locator('[data-conflict-action="dismiss"]').click();
    await page.locator('[data-dialog="conflict"]').waitFor({ state: "hidden" });
    await checkSelection(false);
});
test("sidebar password setup completes locking after switching to the narrow layout", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "sidebar_setup", ({ note }) =>
        note({ title: "Resize during setup", body: "Private after setup" })
    );
    const { page, fixture } = session;
    await page.setViewportSize({ width: 1440, height: 900 });
    const panel = await openNoteRows(page);
    await panel.locator('[data-document-id="' + fixture.id + '"] .documents-row-action').click();
    await page.locator('[data-doc-action="lock"]').click();
    const dialog = page.locator('[data-doc-lock-dialog="lock"]');
    await dialog.locator('[data-doc-lock-input="new-password"]').fill(LOCK_PASSWORD);
    await dialog.locator('[data-doc-lock-input="confirm-password"]').fill(LOCK_PASSWORD);
    const setup = Promise.withResolvers<boolean>();
    const release = Promise.withResolvers<void>();
    await page.route("**/api/documents/lock/setup", async (route) => {
        const response = await route.fetch();
        setup.resolve(response.ok());
        await release.promise;
        await route.fulfill({ response });
    });
    const path = "/api/documents/" + fixture.id;
    const locked = page.waitForResponse((response) =>
        new URL(response.url()).pathname === path + "/lock" && response.request().method() === "POST"
    );
    try {
        await dialog.locator('[data-doc-lock-action="confirm"]').click();
        assert(await setup.promise);
        await page.setViewportSize({ width: 800, height: 900 });
        await dialog.waitFor({ state: "detached" });
    } finally {
        release.resolve();
    }
    assert((await locked).ok());
    assert((await apiRequest<{ isLocked: boolean }>(page, path, "GET")).isLocked);
});

test("a failed save blocks locking from both the editor and the sidebar", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "failed_save_lock", ({ note }) =>
        note({ title: "Not saved", body: "server baseline" })
    );
    const { page, fixture } = session;
    await page.setViewportSize({ width: 1440, height: 900 });
    const path = "/api/documents/" + fixture.id;
    await apiRequest(page, "/api/documents/lock/setup", "POST", {
        password: LOCK_PASSWORD, autoLockPolicy: "on_leave", unlockSession: false,
    });
    const panel = await openNoteRows(page);
    const row = panel.locator('[data-document-id="' + fixture.id + '"]');
    await row.locator("h4 button").click();
    await switchDocumentMode(page, "source");
    const source = page.locator('[data-notes-field="source"]');
    const unsaved = "Unpublished3999";
    await page.route("**" + path, (route) => route.request().method() === "PATCH"
        ? route.abort("internetdisconnected") : route.continue());
    await source.fill(unsaved);
    const failed = page.waitForEvent("requestfailed", (req) =>
        req.method() === "PATCH" && new URL(req.url()).pathname === path);
    await page.locator('[data-notes-action="more"]').click();
    await page.locator('[data-doc-action="lock"]').click();
    await failed;
    await row.locator(".documents-row-action").click();
    await page.locator('[data-doc-action="lock"]').click();
    const dialog = page.locator('[data-doc-lock-dialog="lock"]');
    await dialog.locator('[data-doc-lock-input="password"]').fill(LOCK_PASSWORD);
    await dialog.locator('[data-doc-lock-action="confirm"]').click();
    await dialog.getByRole("alert").waitFor();
    assertEquals(await source.inputValue(), unsaved);
    const server = await apiRequest<{ isLocked?: boolean; body: string }>(page, path, "GET");
    assertEquals(Boolean(server.isLocked), false);
    assertEquals(server.body, "server baseline");
});

test.each(["POST", "GET"])("closing during a private password grant relocks despite delayed %s", async (delayed) => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "password_lock_race", ({ note }) =>
        note({ title: "Private", body: "DelayedSecret3999" })
    );
    const { page, fixture } = session;
    const path = "/api/documents/" + fixture.id;
    await apiRequest(page, "/api/documents/lock/setup", "POST", {
        password: LOCK_PASSWORD, autoLockPolicy: "on_leave", documentId: fixture.id,
    });
    await apiRequest(page, path + "/lock", "POST", { version: fixture.version, password: LOCK_PASSWORD });
    await apiRequest(page, "/api/documents/lock/relock", "POST");
    await page.route("**/api/documents/events", (route) => route.abort());
    await page.reload();
    const panel = await openNoteRows(page);
    await panel.locator('[data-document-id="' + fixture.id + '"] h4 button').click();
    const gate = page.locator('[data-doc-lock-gate="true"]');
    await gate.locator('[data-doc-lock-input="password"]').fill(LOCK_PASSWORD);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const delayedPath = delayed === "POST" ? "/api/documents/lock/unlock" : path;
    await page.route("**" + delayedPath, async (route) => {
        const response = await route.fetch();
        started.resolve();
        await release.promise;
        await route.fulfill({ response });
    }, { times: 1 });
    try {
        await gate.locator('[data-doc-lock-action="unlock"]').click();
        await started.promise;
        await panel.locator('[data-window-action="close"]').click();
        if (delayed === "POST") release.resolve();
        await panel.waitFor({ state: "detached" });
        const status = await apiRequest<{ unlocked: boolean }>(page, "/api/documents/lock/status", "GET");
        assertEquals(status.unlocked, false);
    } finally {
        release.resolve();
    }
});

test("Documents lock: setup, gate, wrong/right password, relock, search/asset isolation, on_leave, and permanent unlock", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(
        harness,
        "doc_lock_user",
        async ({ note }) => {
            const secretDoc = await note({
                title: "Confidential Plan",
                body: "UltraSecretToken9988",
            });
            const normalDoc = await note({
                title: "Normal Note",
                body: "Public body text",
            });
            return { secretDoc, normalDoc };
        },
    );
    const { page, fixture: { secretDoc, normalDoc } } = session;
    const uploadedAssetId = await page.evaluate(
        async ({ docId, bytes }) => {
            const form = new FormData();
            form.append(
                "file",
                new File([new Uint8Array(bytes)], "secret.png", {
                    type: "image/png",
                }),
            );
            form.append("kind", "image");
            const res = await fetch(`/api/documents/${docId}/assets`, {
                method: "POST",
                body: form,
                credentials: "same-origin",
            });
            const json = await res.json();
            return json.data.assetId as string;
        },
        { docId: secretDoc.id, bytes: Array.from(ONE_PIXEL_PNG) },
    );

    await openNoteRows(page);
    await page.locator(`[data-document-id="${secretDoc.id}"] h4 button`).click();
    await page.locator(".document-editor-container .ProseMirror").waitFor();

    await runE2eStep(
        "setup password and lock document from editor more menu",
        async () => {
            await page.locator('[data-notes-action="more"]').click();
            await page.locator('[data-doc-action="lock"]').click();

            const dialog = page.locator('[data-doc-lock-dialog="lock"]');
            await dialog.waitFor();
            await dialog.locator('[data-doc-lock-input="new-password"]').fill(
                LOCK_PASSWORD,
            );
            await dialog.locator('[data-doc-lock-input="confirm-password"]')
                .fill(LOCK_PASSWORD);
            await dialog.locator('[data-doc-lock-action="confirm"]').click();
            await dialog.waitFor({ state: "hidden" });

            await page.locator('[data-doc-action="relock"]').waitFor();
            const row = page.locator(`[data-document-id="${secretDoc.id}"]`);
            await row.locator('[data-doc-locked="true"]').waitFor();
            const rowText = await row.innerText();
            assert(rowText.includes("Confidential Plan"));
            assert(!rowText.includes("UltraSecretToken9988"));
        },
    );

    await runE2eStep(
        "manual relock shows lock gate, blocks wrong password, unlocks on right password",
        async () => {
            await page.locator('[data-doc-action="relock"]').click();
            const gate = page.locator('[data-doc-lock-gate="true"]');
            await gate.waitFor();
            assertEquals(
                await page.locator(".document-editor-container .ProseMirror")
                    .count(),
                0,
            );

            // Search finds title, never secret body; asset API returns 423.
            const titleHits = await apiRequest<{ items: Array<{ id: string }> }>(
                page,
                "/api/documents/search?q=Confidential",
                "GET",
            );
            assertEquals(
                titleHits.items.map((d) => d.id),
                [secretDoc.id],
            );
            const bodyHits = await apiRequest<{ items: Array<{ id: string }> }>(
                page,
                "/api/documents/search?q=UltraSecretToken9988",
                "GET",
            );
            assertEquals(bodyHits.items.length, 0);
            const assetStatus = await page.evaluate(
                async ({ docId, assetId }) => {
                    const res = await fetch(
                        `/api/documents/${docId}/assets/${assetId}`,
                        { credentials: "same-origin" },
                    );
                    return res.status;
                },
                { docId: secretDoc.id, assetId: uploadedAssetId },
            );
            assertEquals(assetStatus, 423);

            // Wrong password shows error alert and stays locked.
            await gate.locator('[data-doc-lock-input="password"]').fill(
                "wrong-pass",
            );
            await gate.locator('[data-doc-lock-action="unlock"]').click();
            await gate.locator('[role="alert"]').waitFor();
            assert(await gate.isVisible());

            // Correct password unlocks and renders ProseMirror editor.
            await gate.locator('[data-doc-lock-input="password"]').fill(
                LOCK_PASSWORD,
            );
            await gate.locator('[data-doc-lock-action="unlock"]').click();
            const editor = page.locator(
                ".document-editor-container .ProseMirror",
            );
            await editor.waitFor();
            assert((await editor.innerText()).includes("UltraSecretToken9988"));
        },
    );

    await runE2eStep(
        "reload shows lock gate again after manual relock",
        async () => {
            await page.locator('[data-doc-action="relock"]').click();
            await page.locator('[data-doc-lock-gate="true"]').waitFor();
            await page.reload();
            await openNoteRows(page);
            await page.locator(`[data-document-id="${secretDoc.id}"] h4 button`)
                .click();
            await page.locator('[data-doc-lock-gate="true"]').waitFor();
        },
    );

    await runE2eStep(
        "on_leave policy re-locks when switching away and back",
        async () => {
            await apiRequest(
                page,
                "/api/documents/lock/policy",
                "PATCH",
                { autoLockPolicy: "on_leave" },
            );
            const gate = page.locator('[data-doc-lock-gate="true"]');
            await gate.waitFor();
            await gate.locator('[data-doc-lock-input="password"]').fill(
                LOCK_PASSWORD,
            );
            await gate.locator('[data-doc-lock-action="unlock"]').click();
            await page.locator(".document-editor-container .ProseMirror")
                .waitFor();

            // Switch to normal document and back to secret document.
            await page.locator(`[data-document-id="${normalDoc.id}"] h4 button`)
                .click();
            await page.waitForFunction(() =>
                document.querySelector<HTMLInputElement>(
                    '[data-notes-field="title"]',
                )?.value === "Normal Note"
            );
            await page.locator(`[data-document-id="${secretDoc.id}"] h4 button`)
                .click();
            await page.locator('[data-doc-lock-gate="true"]').waitFor();
        },
    );

    await runE2eStep(
        "permanent unlock restores plaintext searchability",
        async () => {
            const gate = page.locator('[data-doc-lock-gate="true"]');
            await gate.locator('[data-doc-lock-input="password"]').fill(
                LOCK_PASSWORD,
            );
            await gate.locator('[data-doc-lock-action="unlock"]').click();
            await page.locator(".document-editor-container .ProseMirror")
                .waitFor();

            await page.locator('[data-notes-action="more"]').click();
            await page.locator('[data-doc-action="unlock-permanent"]').click();
            const dialog = page.locator(
                '[data-doc-lock-dialog="unlock-permanent"]',
            );
            await dialog.waitFor();
            await dialog.locator('[data-doc-lock-action="confirm"]').click();
            await dialog.waitFor({ state: "hidden" });

            await page.locator('[data-doc-action="relock"]').waitFor({
                state: "hidden",
            });
            const hits = await apiRequest<{ items: Array<{ id: string }> }>(
                page,
                "/api/documents/search?q=UltraSecretToken9988",
                "GET",
            );
            assertEquals(hits.items.map((d) => d.id), [secretDoc.id]);
        },
    );
});


test("closing a loaded private document must retry a failed relock before leaving", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "retry_loaded_lock", ({ note }) =>
        note({ title: "Private", body: "PrivateText3999" })
    );
    const { page, fixture } = session;
    await apiRequest(page, "/api/documents/lock/setup", "POST", {
        password: LOCK_PASSWORD, autoLockPolicy: "on_leave", documentId: fixture.id,
    });
    await apiRequest(page, "/api/documents/" + fixture.id + "/lock", "POST", {
        version: fixture.version, password: LOCK_PASSWORD,
    });
    const panel = await openNoteRows(page);
    await panel.locator('[data-document-id="' + fixture.id + '"] h4 button').click();
    await page.locator('[data-doc-action="relock"]').waitFor();
    await page.route("**/api/documents/lock/relock", (route) => route.abort(), { times: 1 });
    await panel.locator('[data-window-action="close"]').click();
    await page.locator('[data-doc-action="retry-lock"]').waitFor();
    await page.locator('[data-doc-lock-gate="true"]').waitFor();
    const status = () => apiRequest<{ unlocked: boolean }>(page, "/api/documents/lock/status", "GET");
    assertEquals((await status()).unlocked, true);
    await closeLibrary(page);
    assertEquals((await status()).unlocked, false);
});

test.each(["lock", "unlock-permanent"])("sidebar %s protects unsaved changes in the active private document", async (mode) => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "sidebar_grant", async ({ note }) => ({
        first: await note({ title: "Private A", body: "server baseline" }),
        second: await note({ title: "Target B", body: "target #granttransfer\n\n- [ ] Target task" }),
    }));
    const { page, fixture: { first, second } } = session;
    await page.setViewportSize({ width: 1440, height: 900 });
    await apiRequest(page, "/api/documents/lock/setup", "POST", {
        password: LOCK_PASSWORD, autoLockPolicy: "on_leave", documentId: first.id,
    });
    const target = "/api/documents/" + second.id;
    if (mode === "unlock-permanent")
        await apiRequest(page, target + "/lock", "POST", { password: LOCK_PASSWORD });
    const path = "/api/documents/" + first.id;
    await apiRequest(page, path + "/lock", "POST", { password: LOCK_PASSWORD });
    if (mode === "unlock-permanent") {
        const connected = page.waitForResponse((response) =>
            new URL(response.url()).pathname === "/api/documents/events" && response.ok()
        );
        await page.reload();
        await connected;
    }
    const panel = await openNoteRows(page);
    await panel.locator('[data-document-id="' + first.id + '"] h4 button').click();
    await page.locator('[data-doc-action="relock"]').waitFor();
    await switchDocumentMode(page, "source");
    await page.route("**" + path, (route) => route.request().method() === "PATCH"
        ? route.abort("internetdisconnected") : route.continue());
    const source = page.locator('[data-notes-field="source"]');
    await source.fill("private unpublished input");
    const guard = page.locator("[data-document-private-guard]");
    for (const choice of ["stay", "retry"]) {
        await panel.locator('[data-document-id="' + second.id + '"] .documents-row-action').click();
        await page.locator('[data-doc-action="' + mode + '"]').click();
        const dialog = page.locator('[data-doc-lock-dialog="' + mode + '"]');
        await dialog.locator('[data-doc-lock-input="password"]').fill(LOCK_PASSWORD);
        await dialog.locator('[data-doc-lock-action="confirm"]').click();
        await guard.waitFor();
        assertEquals(await source.inputValue(), "private unpublished input");
        const status = await apiRequest<{ unlockedDocumentId: string }>(page, "/api/documents/lock/status", "GET");
        assertEquals(status.unlockedDocumentId, first.id);
        if (choice === "retry") await page.unroute("**" + path);
        if (choice === "retry" && mode === "unlock-permanent") {
            const refreshed = Promise.all(["tags", "tasks/summary"].map((suffix) =>
                page.waitForResponse((response) =>
                    new URL(response.url()).pathname === "/api/documents/" + suffix && response.ok()
                )
            ));
            // Let A's relock remove the dialog and fetch summaries while B is still private.
            await page.route("**" + target + "/lock", async (route) => {
                await refreshed;
                await dialog.waitFor({ state: "detached" });
                await route.continue();
            }, { times: 1 });
        }
        // Relocking the first document can hide the dialog before the target write completes.
        const completed = choice === "retry" ? page.waitForResponse((response) =>
            new URL(response.url()).pathname === target + "/lock" &&
            response.request().method() === (mode === "lock" ? "POST" : "DELETE"),
        ) : undefined;
        await guard.locator('[data-private-leave="' + choice + '"]').click();
        await guard.waitFor({ state: "detached" });
        if (completed) assert((await completed).ok());
        await dialog.waitFor({ state: "hidden" });
    }
    const result = await apiRequest<{ isLocked?: boolean }>(page, target, "GET");
    assertEquals(Boolean(result.isLocked), mode === "lock");
    if (mode === "unlock-permanent") {
        await panel.locator(".documents-tag-chip").filter({ hasText: "#granttransfer" }).waitFor();
        await panel.locator('[data-notes-view="tasks"] .documents-entry-count').filter({ hasText: /^1$/ }).waitFor();
    }
    await apiRequest(page, "/api/documents/lock/unlock", "POST", { documentId: first.id, password: LOCK_PASSWORD });
    assertEquals((await apiRequest<{ body: string }>(page, path, "GET")).body, "private unpublished input");
});

test("Private unsynced content blocks switch, close and relock; a forced relock still purges it", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
    await using harness = await openE2eHarness({ domOnly: true });
    await using browser = await openDocumentPage(harness, "doc_private_failure", async ({ note }) => ({
        secret: await note({ title: "需保护的原件", body: "server baseline" }),
        other: await note({ title: "对照", body: "other" }),
    }));
    const { page, fixture: { secret, other } } = browser;
    const path = "/api/documents/" + secret.id;
    await apiRequest(page, "/api/documents/lock/setup", "POST", {
        password: LOCK_PASSWORD, autoLockPolicy: "on_leave", documentId: secret.id,
    });
    await apiRequest(page, path + "/lock", "POST", { version: secret.version, password: LOCK_PASSWORD });
    const panel = await openNoteRows(page);
    const row = (id: string) => panel.locator('[data-document-id="' + id + '"] h4 button');
    await row(secret.id).click();
    await page.locator('[data-doc-action="relock"]').waitFor();
    await switchDocumentMode(page, "source");
    const source = page.locator('[data-notes-field="source"]');
    const text = "private-unconfirmed-sentinel";
    await page.route("**" + path, (route) => route.request().method() === "PATCH"
        ? route.abort("internetdisconnected") : route.continue());
    await source.fill(text);
    const dialog = page.locator("[data-document-private-guard]");
    for (const action of [
        row(other.id),
        panel.locator('[data-window-action="close"]'),
        panel.locator('[data-window-action="minimize"]'),
        page.locator('[data-doc-action="relock"]'),
    ]) {
        await action.click();
        await dialog.waitFor();
        assertEquals(await source.inputValue(), text);
        await dialog.locator('[data-private-leave="stay"]').click();
        await dialog.waitFor({ state: "detached" });
        assertEquals(await source.inputValue(), text);
    }
    await row(other.id).click();
    await dialog.waitFor();
    await apiRequest(page, "/api/documents/lock/relock", "POST");
    const gate = page.locator('[data-doc-lock-gate="true"]');
    await gate.waitFor();
    assertEquals(await dialog.count(), 0);
    assertEquals(await source.count(), 0);
    const onDisk = await page.evaluate(async (value) => {
        if (JSON.stringify(localStorage).includes(value) || JSON.stringify(sessionStorage).includes(value)) return true;
        if (!(await indexedDB.databases()).some((d) => d.name === "searcher-client")) return false;
        const { promise, resolve, reject } = Promise.withResolvers<boolean>();
        const open = indexedDB.open("searcher-client");
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const db = open.result;
                const all = db.transaction("state").objectStore("state").getAll();
                all.onerror = () => reject(all.error);
                all.onsuccess = () => { db.close(); resolve(JSON.stringify(all.result).includes(value)); };
            };
        return promise;
    }, text);
    assertEquals(onDisk, false);
    await page.unroute("**" + path);
    await gate.locator('[data-doc-lock-input="password"]').fill(LOCK_PASSWORD);
    await gate.locator('[data-doc-lock-action="unlock"]').click();
    await source.waitFor();
    await source.focus();
    await page.keyboard.press("Control+z");
    assertEquals(await source.inputValue(), secret.body);
    await source.fill("saved after retry");
    await row(other.id).click();
    await page.waitForFunction((title) => document.querySelector<HTMLInputElement>('[data-notes-field="title"]')?.value === title, other.title);
    await row(secret.id).click();
    await gate.waitFor();
    await gate.locator('[data-doc-lock-input="password"]').fill(LOCK_PASSWORD);
    await gate.locator('[data-doc-lock-action="unlock"]').click();
    await source.waitFor();
    assertEquals(await source.inputValue(), "saved after retry");
    // A second window in the same cookie session takes the exclusive on-leave grant.
    await apiRequest(page, "/api/documents/lock/unlock", "POST", {
        password: LOCK_PASSWORD, documentId: other.id,
    });
    await gate.waitFor();
    assertEquals(await source.count(), 0);
    const grant = await apiRequest<{unlockedDocumentId:string}>(page, "/api/documents/lock/status");
    assertEquals(grant.unlockedDocumentId, other.id);
});
