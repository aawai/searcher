import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { openNoteRows } from "./helpers/library.ts";
import { scopedEnv } from "./helpers/fake-ai.ts";
import {
    apiRequest,
    loginAndVisit,
    openE2eHarness,
} from "./helpers/production-app.ts";

const ENCRYPTION_KEY = "documents-lock-e2e-key";
const LOCK_PASSWORD = "e2e-lock-password";

const ONE_PIXEL_PNG = Uint8Array.from(
    atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    ),
    (ch) => ch.charCodeAt(0),
);

test("Documents lock: setup, gate, wrong/right password, relock, search/asset isolation, on_leave, and permanent unlock", async () => {
    using _key = scopedEnv("ENCRYPTION_KEY", ENCRYPTION_KEY, {
        override: true,
    });
    await using harness = await openE2eHarness();
    const credentials = await harness.app.seedAskFixtureUser({
        username: "doc_lock_user",
        password: "Doc-lock-pass-123!",
    });
    const { page } = await harness.newPage({
        viewport: { width: 1440, height: 900 },
    });
    await loginAndVisit(page, harness.origin, "/", credentials);

    // Seed secret & normal documents via API, plus an image attachment on the secret doc.
    const secretDoc = await apiRequest<{ id: string }>(
        page,
        "/api/documents",
        "POST",
        {
            title: "Confidential Plan",
            body: "UltraSecretToken9988",
        },
    );
    const normalDoc = await apiRequest<{ id: string }>(
        page,
        "/api/documents",
        "POST",
        {
            title: "Normal Note",
            body: "Public body text",
        },
    );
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

    await page.reload();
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
            await page.waitForTimeout(300);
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
