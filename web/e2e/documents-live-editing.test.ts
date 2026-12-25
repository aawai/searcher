import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { openNoteRows } from "./helpers/library.ts";
import {
    apiRequest,
    loginAndVisit,
    openE2eHarness,
} from "./helpers/production-app.ts";

test("Documents rich editing: IME, shortcuts and silent cloud replacement", async () => {
    await using harness = await openE2eHarness();
    const credentials = await harness.app.seedAskFixtureUser({
        username: "doc_live_user",
        password: "Doc-live-pass-123!",
    });
    const { page } = await harness.newPage({
        viewport: { width: 1440, height: 900 },
    });
    await loginAndVisit(page, harness.origin, "/", credentials);
    const { id } = await apiRequest<{ id: string }>(
        page,
        "/api/documents",
        "POST",
        { title: "Live business", body: "旧正文" },
    );
    await page.reload();
    await openNoteRows(page);
    await page.locator(`[data-document-id="${id}"] h4 button`).click();

    const live = page.locator(".document-editor-container .ProseMirror");
    await live.waitFor();
    const writes: Array<{ body: string; origin: string }> = [];
    page.on("request", (req) => {
        if (
            req.method() === "PATCH" &&
            req.url().endsWith(`/api/documents/${id}`)
        ) writes.push(req.postDataJSON());
    });
    const savedStatus = page.locator(
        '.document-save-status[data-status="saved"]',
    );
    const conflictDialog = page.locator(
        '[role="dialog"][data-dialog="conflict"]',
    );

    await runE2eStep(
        "IME does not save or format partial composition; final text autosaves",
        async () => {
            await live.fill("中文输入");
            await live.dispatchEvent("compositionstart", { data: "中文" });
            await live.dispatchEvent("keydown", {
                key: "b",
                ctrlKey: true,
                isComposing: true,
            });
            await page.waitForTimeout(1800);
            assertEquals(writes, []);
            assertEquals(await live.locator("strong").count(), 0);
            await live.dispatchEvent("compositionend", { data: "中文输入" });
            await savedStatus.waitFor();
            assertEquals(writes.at(-1)?.origin, "autosave");
            assertEquals(writes.at(-1)?.body.trim(), "中文输入");
        },
    );

    await runE2eStep(
        "selection, undo/redo and Ctrl+S manual save keep the user's edits",
        async () => {
            await live.fill("中文链接");
            await live.press("Control+a");
            await live.press("Control+b");
            assertEquals(
                await live.locator("strong").textContent(),
                "中文链接",
            );
            await live.press("Control+z");
            assertEquals(await live.locator("strong").count(), 0);
            await live.press("Control+Shift+z");
            assertEquals(
                await live.locator("strong").textContent(),
                "中文链接",
            );
            const response = page.waitForResponse((res) =>
                res.request().method() === "PATCH" &&
                res.url().endsWith(`/api/documents/${id}`)
            );
            await live.press("Control+s");
            assertEquals((await response).status(), 200);
            assertEquals(writes.at(-1)?.origin, "manual");
        },
    );

    await runE2eStep(
        "clean editor adopts a cloud replacement silently; dirty editor keeps user edits",
        async () => {
            const remoteUpdate = async (body: string) => {
                const { version } = await apiRequest<{ version: number }>(
                    page,
                    `/api/documents/${id}`,
                );
                await apiRequest(page, `/api/documents/${id}`, "PATCH", {
                    version,
                    body,
                });
            };
            await savedStatus.waitFor();
            await remoteUpdate("云端静默替换");
            await page.waitForFunction(
                () =>
                    document.querySelector(
                        ".document-editor-container .ProseMirror",
                    )?.textContent === "云端静默替换",
            );
            assertEquals(await conflictDialog.count(), 0);
            await live.fill("用户尚未保存的编辑");
            await remoteUpdate("另一设备的更新");
            await conflictDialog.waitFor();
            assertEquals(
                await live.textContent(),
                "用户尚未保存的编辑",
                "a cloud change must never overwrite dirty local text",
            );
        },
    );
});
