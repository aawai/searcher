import { runE2eStep } from "./helpers/step.ts";
import { test } from "vitest";
import type { Page } from "playwright";
import { Buffer } from "node:buffer";
import { assert, assertEquals } from "@std/assert";
import { settlePresentation } from "./helpers/browser.ts";
import { openNoteRows, switchDocumentMode } from "./helpers/library.ts";
import { openDocumentPage } from "./helpers/documents.ts";
import { apiRequest, openE2eHarness } from "./helpers/production-app.ts";

const PDF_BYTES = Buffer.from(
    "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n",
);

async function assertAttachmentAlert(page: Page, expected: string) {
    const alert = page.locator('.document-editor-alert[role="alert"]');
    await alert.waitFor();
    const text = await alert.innerText();
    assert(text.includes(expected), text);
}

test.each([
    { failFirst: true, paste: false },
    { failFirst: false, paste: false },
    { failFirst: false, paste: true },
])("A remote favorite keeps uploads but invalidates insertion (failure: $failFirst, paste: $paste)", async ({ failFirst, paste }) => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "source_upload", ({ note }) =>
        note({ title: "Source upload", body: "Keep this body" })
    );
    const { page, fixture: { id, version, body } } = session;
    const connected = page.waitForResponse((response) =>
        new URL(response.url()).pathname === "/api/documents/events" && response.ok()
    );
    await page.reload();
    await connected;
    await openNoteRows(page);
    await page.locator('[data-document-id="' + id + '"] h4 button').click();
    const rich = page.locator(".document-editor-container .ProseMirror");
    if (paste) await rich.waitFor();
    else await switchDocumentMode(page, "source");
    const source = page.locator('[data-notes-field="source"]');
    const original = await (paste ? rich : source).elementHandle();
    assert(original);
    await page.locator('[data-notes-action="toggle-attachments"]').click();
    const panel = page.locator('[data-notes-attachments-panel="true"]');
    const release = Promise.withResolvers<void>();
    const assets = "**/api/documents/" + id + "/assets";
    let first = true;
    await page.route(assets, async (route) => {
        if (first && route.request().method() === "POST") {
            first = false;
            await release.promise;
            if (failFirst) {
                await route.fulfill({ status: 422, json: { status: false, message: "首个附件上传失败" } });
                return;
            }
        }
        await route.continue();
    });
    const upload = page.waitForRequest(assets);
    try {
        if (paste) {
            await rich.evaluate((element, bytes) => {
                const clipboardData = new DataTransfer();
                clipboardData.items.add(new File([new Uint8Array(bytes)], "remote.pdf", { type: "application/pdf" }));
                element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
            }, Array.from(PDF_BYTES));
        } else {
            await panel.locator('input[type="file"]').setInputFiles([
                { name: "remote.pdf", mimeType: "application/pdf", buffer: PDF_BYTES },
                { name: "remaining.pdf", mimeType: "application/pdf", buffer: Buffer.concat([PDF_BYTES, Buffer.from("\n")]) },
            ]);
        }
        await upload;
        const refreshed = page.waitForResponse(assets + "?kind=file");
        await apiRequest(page, "/api/documents/" + id, "PATCH", { version, isFavorite: true });
        if (!paste) await page.waitForFunction((node) => !node.isConnected, original);
        const response = await refreshed;
        assertEquals((await response.json()).data.items, []);
    } finally {
        release.resolve();
    }
    const items = panel.locator("[data-notes-attachment-item]");
    await items.filter({ hasText: paste ? "remote.pdf" : "remaining.pdf" }).waitFor();
    assertEquals(await items.filter({ hasText: "remote.pdf" }).count(), failFirst ? 0 : 1);
    await assertAttachmentAlert(page, failFirst ? "首个附件上传失败" : "从附件面板重新插入");
    assertEquals(paste ? await rich.textContent() : await source.inputValue(), body);
});

test("Entering read-only reports an in-flight panel failure without sending the next file", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "readonly_upload", ({ note }) =>
        note({ title: "Pending upload", body: "Unchanged" })
    );
    const { page, fixture: { id } } = session;
    await openNoteRows(page);
    await page.locator('[data-document-id="' + id + '"] h4 button').click();
    const rich = page.locator(".document-editor-container .ProseMirror");
    await rich.waitFor();
    await page.locator('[data-notes-action="toggle-attachments"]').click();
    const release = Promise.withResolvers<void>();
    const assets = "**/api/documents/" + id + "/assets";
    let sent = 0;
    await page.route(assets, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        sent++;
        await release.promise;
        await route.fulfill({ status: 422, json: { status: false, message: "只读前上传失败" } });
    });
    const upload = page.waitForRequest(assets);
    try {
        await page.locator('[data-notes-attachments-panel="true"] input[type="file"]').setInputFiles([
            { name: "pending.pdf", mimeType: "application/pdf", buffer: PDF_BYTES },
            { name: "skipped.pdf", mimeType: "application/pdf", buffer: PDF_BYTES },
        ]);
        await upload;
        await page.locator('[data-notes-action="more"]').click();
        await page.locator('[data-notes-action="enter-readonly"]').click();
    } finally {
        release.resolve();
    }
    await page.locator('[data-notes-action="exit-readonly"]').waitFor();
    await assertAttachmentAlert(page, "只读前上传失败");
    assertEquals(sent, 1);
    assertEquals(await rich.textContent(), "Unchanged");
});

test.each([false, true])("Panel feedback survives switching to source mode (upload fails: %s)", async (fail) => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "switch_upload", ({ note }) =>
        note({ title: "Switch mode", body: "Keep this body" })
    );
    const { page, fixture: { id, body } } = session;
    await openNoteRows(page);
    await page.locator('[data-document-id="' + id + '"] h4 button').click();
    const rich = page.locator(".document-editor-container .ProseMirror");
    await rich.waitFor();
    await page.locator('[data-notes-action="toggle-attachments"]').click();
    const panel = page.locator('[data-notes-attachments-panel="true"]');
    const release = Promise.withResolvers<void>();
    const assets = "**/api/documents/" + id + "/assets";
    const message = "Rejected pending file";
    await page.route(assets, async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        await release.promise;
        if (fail) await route.fulfill({ status: 422, json: { status: false, message } });
        else await route.continue();
    });
    const upload = page.waitForRequest(assets);
    try {
        await panel.locator('input[type="file"]').setInputFiles({
            name: "pending.pdf", mimeType: "application/pdf", buffer: PDF_BYTES,
        });
        await upload;
        await switchDocumentMode(page, "source");
        await rich.waitFor({ state: "detached" });
    } finally {
        release.resolve();
    }
    await assertAttachmentAlert(page, fail ? message : "从附件面板重新插入");
    const item = panel.locator("[data-notes-attachment-item]").filter({ hasText: "pending.pdf" });
    assertEquals(await item.count(), fail ? 0 : 1);
    assertEquals(await page.locator('[data-notes-field="source"]').inputValue(), body);
});

test.each([false, true])("Favorite during attachment extraction preserves feedback, not insertion (download fails: %s)", async (fail) => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(harness, "extract_favorite", async ({ note }, context) => {
        const doc = await note({ title: "Extract attachment", body: "Original body" });
        const sheet = await context.newPage();
        await sheet.setContent("<p>Quarterly Engineering Review 2026. Engineering milestones and delivery results.</p>");
        const buffer = await sheet.pdf();
        await sheet.close();
        const response = await context.request.post(harness.origin + "/api/documents/" + doc.id + "/assets", {
            headers: { Origin: harness.origin },
            multipart: { kind: "file", file: { name: "report.pdf", mimeType: "application/pdf", buffer } },
        });
        assert(response.ok(), await response.text());
        return doc;
    });
    const { page, fixture: { id, version, body } } = session;
    const connected = page.waitForResponse((response) =>
        new URL(response.url()).pathname === "/api/documents/events" && response.ok()
    );
    await page.reload();
    await connected;
    await openNoteRows(page);
    await page.locator('[data-document-id="' + id + '"] h4 button').click();
    await switchDocumentMode(page, "source");
    const source = page.locator('[data-notes-field="source"]');
    const original = await source.elementHandle();
    assert(original);
    await page.locator('[data-notes-action="toggle-attachments"]').click();
    const report = page.locator("[data-notes-attachment-item]").filter({ hasText: "report.pdf" });
    await report.locator('button[aria-haspopup="menu"]').click();
    const download = "**/api/documents/" + id + "/assets/*";
    const release = Promise.withResolvers<void>();
    await page.route(download, async (route) => {
        await release.promise;
        if (fail) await route.fulfill({ status: 503 });
        else await route.continue();
    });
    const request = page.waitForRequest(download);
    try {
        await page.locator('[data-notes-action="extract-attachment"]').click();
        await request;
        await apiRequest(page, "/api/documents/" + id, "PATCH", { version, isFavorite: true });
        await page.waitForFunction((node) => !node.isConnected, original);
    } finally {
        release.resolve();
    }
    await assertAttachmentAlert(page, fail ? "HTTP 503" : "重新提取正文");
    assertEquals(await source.inputValue(), body);
});

test("Documents attachments: upload, inline card, panel, delete guard, AlertDialog, and theme/viewport layout", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openDocumentPage(
        harness,
        "doc_attach_user",
        ({ note }) => note({ title: "Attachment E2E", body: "Intro paragraph." }),
    );
    const { page, fixture: { id } } = session;
    await openNoteRows(page);
    await page.locator(`[data-document-id="${id}"] h4 button`).click();

    const editor = page.locator(".document-editor-container .ProseMirror");
    await editor.waitFor();

    const toggleBtn = page.locator('[data-notes-action="toggle-attachments"]');
    await toggleBtn.waitFor();
    await toggleBtn.click();

    const panel = page.locator('[data-notes-attachments-panel="true"]');
    await panel.waitFor();

    await runE2eStep(
        "upload PDF shows inline card and panel entry, blocks deleting referenced file",
        async () => {
            const fileInput = panel.locator('input[type="file"]');
            await fileInput.setInputFiles({
                name: "Q4-report.pdf",
                mimeType: "application/pdf",
                buffer: PDF_BYTES,
            });

            const card = page.locator('[data-notes-attachment-card="true"]');
            await card.waitFor();
            assert(
                (await card.textContent() ?? "").includes("Q4-report.pdf"),
            );

            const item = panel.locator("[data-notes-attachment-item]");
            await item.waitFor();
            assert(
                (await item.textContent() ?? "").includes("Q4-report.pdf"),
            );

            // Wait for autosave so referenced state persists
            await page.locator('.document-save-status[data-status="saved"]')
                .waitFor();

            // Verify light and dark theme rendering and no horizontal overflow on desktop
            await page.evaluate(() => {
                document.documentElement.dataset.theme = "light";
            });
            const overflowLight = await panel.evaluate((el) =>
                el.scrollWidth > el.clientWidth + 1
            );
            assertEquals(overflowLight, false);

            await page.evaluate(() => {
                document.documentElement.dataset.theme = "dark";
            });
            const overflowDesktop = await panel.evaluate((el) =>
                el.scrollWidth > el.clientWidth + 1
            );
            assertEquals(overflowDesktop, false);

            // Switch to narrow viewport and verify drawer opens cleanly
            await page.setViewportSize({ width: 430, height: 860 });
            await panel.waitFor({ state: "hidden" });
            await toggleBtn.click();
            await panel.waitFor();
            const overflowNarrow = await panel.evaluate((el) =>
                el.scrollWidth > el.clientWidth + 1
            );
            assertEquals(overflowNarrow, false);
            await page.keyboard.press("Escape");
            await page.setViewportSize({ width: 1440, height: 900 });
            await panel.waitFor();

            // Referenced item has delete disabled in menu
            await item.locator('button[aria-haspopup="menu"]').click();
            const deleteItem = page.locator(
                '[data-notes-action="delete-attachment"]',
            );
            await deleteItem.waitFor();
            assertEquals(
                await deleteItem.getAttribute("aria-disabled"),
                "true",
            );
            await page.keyboard.press("Escape");
        },
    );

    await runE2eStep(
        "remove card from body enables delete via AlertDialog and persists in source mode",
        async () => {
            const card = page.locator('[data-notes-attachment-card="true"]');
            await card.click();
            const popover = page.locator(
                '[data-notes-attachment-popover="true"]',
            );
            await popover.waitFor();
            // Dismiss popover while keeping card selected, then re-click same card
            await page.locator(".document-editor-scroll-area").evaluate((el) => {
                el.dispatchEvent(new Event("scroll"));
            });
            await popover.waitFor({ state: "detached" });
            // Verify Escape closes attachment popover even when focus stays in editor
            await card.click();
            await popover.waitFor();
            await page.keyboard.press("Escape");
            await popover.waitFor({ state: "detached" });

            // Re-open PDF inline preview and confirm backend sends non-sandbox CSP
            const item = panel.locator("[data-notes-attachment-item]");
            const inlineRespPromise = page.waitForResponse((res) =>
                res.url().includes("/assets/") &&
                res.url().includes("disposition=inline")
            );
            await item.locator('button[aria-haspopup="menu"]').click();
            await page.locator('[data-notes-action="preview-attachment"]')
                .click();
            const pdfPreviewDialog = page.locator(
                '[data-notes-attachment-preview="true"]',
            );
            await pdfPreviewDialog.waitFor();
            const inlineResp = await inlineRespPromise;
            assertEquals(inlineResp.status(), 200);
            assertEquals(
                inlineResp.headers()["content-security-policy"]?.includes(
                    "sandbox",
                ),
                false,
            );
            await page.keyboard.press("Escape");
            await pdfPreviewDialog.waitFor({ state: "detached" });

            // Remove card from body via semantic action attribute
            await card.click();
            await popover.waitFor();
            await popover.locator(
                '[data-notes-action="remove-attachment-from-body"]',
            ).click();
            await card.waitFor({ state: "detached" });

            // Wait for autosave
            await page.locator('.document-save-status[data-status="saved"]')
                .waitFor();

            // Panel remains accessible in source mode
            await page.locator("[data-doc-mode-trigger]").hover();
            await page.locator("[data-doc-mode-trigger]").click();
            await page.locator('[data-doc-mode="source"]').click();
            await page.locator('[data-notes-field="source"]').waitFor();
            await panel.waitFor();

            await item.locator('button[aria-haspopup="menu"]').click();
            await page.locator('[data-notes-action="delete-attachment"]')
                .click();

            const confirmDialog = page.locator('[role="alertdialog"]');
            await confirmDialog.waitFor();
            assert((await confirmDialog.textContent())?.includes("继续占用空间"));
            await confirmDialog.locator(
                '[data-notes-action="confirm-delete-attachment"]',
            ).click();
            await item.waitFor({ state: "detached" });
        },
    );

    await runE2eStep(
        "long text preview dialog has a single inner scrollbar and fixed header",
        async () => {
            const longYaml = Buffer.from(
                Array.from({ length: 120 }, (_, i) => `rule_${i}: "DOMAIN-SUFFIX,example-${i}.com,DIRECT"`).join("\n"),
            );
            const fileInput = panel.locator('input[type="file"]');
            await fileInput.setInputFiles({
                name: "clash.yaml",
                mimeType: "application/yaml",
                buffer: longYaml,
            });
            const yamlItem = panel.locator('[data-notes-attachment-item]').first();
            await yamlItem.waitFor();

            await yamlItem.locator('button[aria-haspopup="menu"]').click();
            await page.locator('[data-notes-action="preview-attachment"]').click();

            const previewDialog = page.locator('[data-notes-attachment-preview="true"]');
            await previewDialog.waitFor();
            const textScroll = previewDialog.locator(".document-attachment-preview-text");
            await textScroll.locator("pre").waitFor();
            await settlePresentation(page, previewDialog);

            const before = await previewDialog.evaluate((dialog) => {
                const header = dialog.querySelector<HTMLElement>('[data-slot="dialog-header"]')!;
                const scroller = dialog.querySelector<HTMLElement>(".document-attachment-preview-text")!;
                return {
                    dialogScrollOverflow: dialog.scrollHeight > dialog.clientHeight + 1,
                    innerCanScroll: scroller.scrollHeight > scroller.clientHeight + 1,
                    headerTop: Math.round(header.getBoundingClientRect().top),
                };
            });
            assertEquals(before.dialogScrollOverflow, false);
            assertEquals(before.innerCanScroll, true);

            await textScroll.evaluate((el) => {
                el.scrollTop = 400;
            });
            assert(await textScroll.evaluate((el) => el.scrollTop > 0));

            const afterHeaderTop = await previewDialog.evaluate((dialog) =>
                Math.round(
                    dialog.querySelector<HTMLElement>('[data-slot="dialog-header"]')!
                        .getBoundingClientRect().top,
                )
            );
            assertEquals(afterHeaderTop, before.headerTop);

            await page.keyboard.press("Escape");
            await previewDialog.waitFor({ state: "detached" });
        },
    );

    await runE2eStep(
        "wide unresized table expands to content up to default max-width and keeps manual resize unbounded",
        async () => {
            const tableBody = [
                "# 人员提成明细",
                "",
                "| 所属机构 | 部门 | 职务 | 姓名 | 一件代发业务量 | 一件代发提成点 | 一件代发提成金额 | 长备注说明 | 其他渠道业务量 | 其他渠道提成金额 |",
                "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
                "| 锦联华东区 | 华东直客 | 经理 | 陈经理 | 520.5 | 41.445992 | 5325.809999999995 | 这是一段非常非常长的备注说明文字，用于验证单元格超过默认最大宽度时会自动换行而不会无限拉宽表格。 | 860 | 14.6346 |",
            ].join("\n");
            const { id: tableDocId } = await apiRequest<{ id: string }>(
                page,
                "/api/documents",
                "POST",
                { title: "Wide Table E2E", body: tableBody },
            );
            await page.reload();
            await openNoteRows(page);
            await page.locator(`[data-document-id="${tableDocId}"] h4 button`)
                .click();

            const table = page.locator(
                ".document-editor-container .document-table-scroll table",
            ).first();
            await table.locator("tbody tr:nth-child(2) td").nth(7).waitFor();
            await settlePresentation(page, table);

            const metrics = await table.evaluate((t) => {
                const scroller = t.closest<HTMLElement>(
                    ".document-table-scroll",
                )!;
                const cells = Array.from(
                    t.querySelectorAll<HTMLElement>("tbody tr:nth-child(2) td"),
                );
                const measure = (idx: number) => {
                    const td = cells[idx];
                    const p = td.querySelector("p") ?? td;
                    const range = document.createRange();
                    range.selectNodeContents(p);
                    const lines = Array.from(range.getClientRects()).filter((
                        r,
                    ) => r.width > 1 && r.height > 1);
                    const uniqueTops = new Set(
                        lines.map((r) => Math.round(r.top / 4)),
                    );
                    return {
                        width: Math.round(td.getBoundingClientRect().width),
                        lineCount: uniqueTops.size,
                    };
                };
                return {
                    tableWidth: Math.round(t.getBoundingClientRect().width),
                    scrollerClientWidth: scroller.clientWidth,
                    scrollerScrollWidth: scroller.scrollWidth,
                    org: measure(0),
                    amount: measure(6),
                    note: measure(7),
                };
            });

            assert(
                metrics.scrollerScrollWidth > metrics.scrollerClientWidth + 10,
                `Expected horizontal scroll: ${JSON.stringify(metrics)}`,
            );
            assertEquals(
                metrics.org.lineCount,
                1,
                `Expected org cell on 1 line: ${JSON.stringify(metrics.org)}`,
            );
            assertEquals(
                metrics.amount.lineCount,
                1,
                `Expected amount cell on 1 line: ${JSON.stringify(metrics.amount)}`,
            );
            assert(
                metrics.note.width <= 265,
                `Expected long note capped near 260px: ${JSON.stringify(metrics.note)}`,
            );
            assert(
                metrics.note.lineCount >= 2,
                `Expected long note to wrap: ${JSON.stringify(metrics.note)}`,
            );

            // Manually drag the first column handle past 260px (to ~340px)
            const firstCell = table.locator("tbody tr:nth-child(2) td").first();
            const cellBox = await firstCell.boundingBox();
            assert(cellBox, "Expected bounding box for first cell");
            const startX = cellBox.x + cellBox.width - 1;
            const startY = cellBox.y + cellBox.height / 2;
            await page.mouse.move(startX, startY);
            const handle = table.locator(".column-resize-handle").first();
            await handle.waitFor();
            const handleBox = await handle.boundingBox();
            assert(handleBox, "Expected bounding box for resize handle");
            const dragFromX = handleBox.x + handleBox.width / 2;
            const dragFromY = handleBox.y + handleBox.height / 2;
            const dragDistance = 240;
            await page.mouse.move(dragFromX, dragFromY);
            await page.mouse.down();
            await page.mouse.move(dragFromX + dragDistance, dragFromY, {
                steps: 8,
            });
            await page.mouse.up();
            await table.and(page.locator('[data-colwidth-mode="partial"]')).waitFor();

            const afterResize = await table.evaluate((t) => {
                const cells = Array.from(
                    t.querySelectorAll<HTMLElement>("tbody tr:nth-child(2) td"),
                );
                return {
                    hasColwidth: t.getAttribute("data-has-colwidth"),
                    colwidthMode: t.getAttribute("data-colwidth-mode"),
                    firstWidth: Math.round(
                        cells[0].getBoundingClientRect().width,
                    ),
                    amountWidth: Math.round(
                        cells[6].getBoundingClientRect().width,
                    ),
                };
            });
            assertEquals(afterResize.hasColwidth, "true");
            assertEquals(afterResize.colwidthMode, "partial");
            assert(
                afterResize.firstWidth > 300,
                `Expected manually resized column > 300px: ${JSON.stringify(afterResize)}`,
            );
            assert(
                afterResize.amountWidth > 120,
                `Expected unresized amount column not crushed to 96px: ${JSON.stringify(afterResize)}`,
            );
        },
    );
});
