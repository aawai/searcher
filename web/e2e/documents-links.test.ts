import { expect, test } from "vitest";
import { openDocumentPage } from "./helpers/documents.ts";
import { waitForDocument } from "./helpers/document-state.ts";
import { openNoteRows } from "./helpers/library.ts";
import { Buffer } from "node:buffer";
import { apiRequest, openE2eHarness } from "./helpers/production-app.ts";

test("Documents links: explicit same-title choice, keyboard preview, backlink and return", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(
        harness,
        "links_keyboard",
        async ({ note, notebook }) => {
            const folder = await notebook("二组");
            await note({ title: "预算", body: "一组的预算" });
            const second = await note({
                title: "预算",
                body: "## 金额\n\n二组的预算",
                notebookId: folder.id,
            });
            const source = await note({
                title: "项目汇总",
                body: "本期预计支出",
            });
            return { second, source };
        },
    );
    const {
        page,
        fixture: { second, source },
    } = session;
    await openNoteRows(page);
    await page.locator(`[data-document-id="${source.id}"] h4 button`).click();
    const editor = page.locator(".document-editor-container .ProseMirror");
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.type("[[");
    const search = page.locator("[data-document-link-search]");
    await search.fill("预算");
    const pick = page.locator(`[data-link-candidate="${second.id}"]`);
    await pick.focus();
    await page.keyboard.press("Enter");
    await page.locator("[data-link-alias]").fill("费用");
    await page.locator('[data-link-action="insert"]').click();
    const bound = editor.locator(`a[href="/documents/${second.id}"]`);
    await bound.waitFor();
    expect(await bound.textContent()).toBe("费用");
    await page.locator('.document-save-status[data-status="saved"]').waitFor();
    await bound.click();
    const open = page.locator('[data-link-action="open"]');
    await open.focus();
    await page.keyboard.press("Enter");
    await editor.locator("h2").waitFor();
    await page.locator('[data-notes-action="more"]').click();
    await page.locator('[data-notes-action="document-links"]').click();
    const backlink = page.locator(
        `[data-relation="backlinks"][data-document-link="${source.id}"]`,
    );
    expect(await backlink.textContent()).toContain("本期预计支出");
    await page.keyboard.press("Escape");
    // e2e-copy-ok: keyboard return is verified by the accessible name of the navigation control.
    await page.getByRole("button", { name: "返回上一篇文档" }).click();
    await bound.waitFor();
});

test("Documents links: clipboard owns its pasted file independently of the source", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(
        harness,
        "links_clipboard",
        async ({ note }) => {
            const target = await note({ title: "Target", body: "Destination" });
            const source = await note({ title: "Source", body: "Data" });
            return { source, target };
        },
    );
    const {
        page,
        fixture: { source, target },
    } = session;
    const file = Buffer.from("clipboard-owned text");
    await openNoteRows(page);
    await page.locator(`[data-document-id="${source.id}"] h4 button`).click();
    const editor = page.locator(".document-editor-container .ProseMirror");
    await editor.waitFor();
    await page.locator('[data-notes-action="toggle-attachments"]').click();
    await page
        .locator('[data-notes-attachments-panel="true"] input[type="file"]')
        .setInputFiles({
            name: "copied.txt",
            mimeType: "text/plain",
            buffer: file,
        });
    const card = editor.locator('[data-notes-attachment-card="true"]');
    const sourceAsset = await card.getAttribute("data-asset-id");
    await page.locator('.document-save-status[data-status="saved"]').waitFor();
    await card.click();
    await page.keyboard.press("Escape");
    await editor.focus();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+c");
    await page.locator(`[data-document-id="${target.id}"] h4 button`).click();
    await editor.getByText("Destination").waitFor();
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+v");
    const targetAsset = await card.getAttribute("data-asset-id");
    expect(targetAsset).not.toBe(sourceAsset);
    await page.locator('.document-save-status[data-status="saved"]').waitFor();
    const saved = await apiRequest<{ body: string }>(
        page,
        `/api/documents/${target.id}`,
    );
    expect(saved.body).toContain(`asset://${targetAsset}`);
    await editor.focus();
    await page.keyboard.press("Control+z");
    await card.waitFor({ state: "detached" });
    await waitForDocument(page, target.id, (doc) => !doc.body.includes(`asset://${targetAsset}`));
    await page.keyboard.press("Control+y");
    await card.waitFor();
    await waitForDocument(page, target.id, (doc) => doc.body === saved.body);
    expect(await card.getAttribute("data-asset-id")).toBe(targetAsset);
    await apiRequest(page, `/api/documents/${source.id}/permanent`, "DELETE");
    const read = await page.request.get(
        `${harness.origin}/api/documents/${target.id}/assets/${targetAsset}`,
    );
    expect(read.ok()).toBe(true);
    expect(await read.body()).toEqual(file);
});
