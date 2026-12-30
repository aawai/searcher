import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { Page } from "playwright";
import type { DocumentDto } from "../../src/shared/documents.ts";
import {
    assertInsidePaper,
    assertSheetStack,
    captureGlyphGeometry,
    flushEditorSave,
    measurePageMode,
    openMoreMenuItem,
    type Orientation,
    type PaperSize,
    physicalPaperDimensions,
    stableLayout,
    THREE_PAGE_MARKERS,
    waitForParagraphInScrollView,
    waitForViewportAndPaper,
} from "./helpers/document-pagination.ts";
import { waitForDocument } from "./helpers/document-state.ts";
import { createEvidenceDirectory } from "./helpers/evidence.ts";
import {
    clickIntoEditor,
    libraryPanel,
    openNoteRows,
    switchDocumentMode,
} from "./helpers/library.ts";
import {
    apiRequest,
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";

function selectionSnapshot(page: Page) {
    return page.evaluate(() => {
        const sel = globalThis.getSelection();
        return {
            text: sel?.toString() ?? "",
            anchorText: sel?.anchorNode?.textContent ?? null,
            anchorOffset: sel?.anchorOffset ?? null,
            focusText: sel?.focusNode?.textContent ?? null,
            focusOffset: sel?.focusOffset ?? null,
        };
    });
}

function uploadFixtureImage(page: Page, documentId: string) {
    return page.evaluate(async (id) => {
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Could not create image fixture");
        ctx.fillStyle = "#eef4ff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#315d9b";
        ctx.fillRect(20, 20, 280, 140);
        const image = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob(
                (b) => b ? resolve(b) : reject(new Error("Encode failed")),
                "image/png",
            )
        );
        const form = new FormData();
        form.append("file", image, "vertical-layout-147.png");
        const res = await fetch(`/api/documents/${id}/assets`, {
            method: "POST",
            body: form,
        });
        if (!res.ok) throw new Error(await res.text());
        return (await res.json()).data as { assetId: string };
    }, documentId);
}

test("Paper draft survives first save; a successful PUT clears a failed load on another note", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    await using session = await openAuthenticatedPage(harness, {
        username: "paper_creation",
        plainAppearance: true,
        contextOptions: { viewport: { width: 1440, height: 900 } },
    });
    const { page } = session;
    const other = await apiRequest<DocumentDto>(page, "/api/documents", "POST", {
        title: "Other paper", body: "Separate settings",
    });
    const win = await openNoteRows(page);
    await win.locator('[data-notes-sidebar] [data-notes-action="create"]').click();
    await switchDocumentMode(win, "page");
    const release = Promise.withResolvers<void>();
    await page.route("**/api/documents", async (route) => {
        if (route.request().method() === "POST") await release.promise;
        await route.continue();
    });
    const drawer = page.locator('[data-notes-drawer="paper-settings"]');
    const landscape = drawer.locator('#paper-orientation-select [role="radio"]').nth(1);
    const margin = drawer.locator("#margin-top-input");
    const save = drawer.locator('button[type="submit"]');
    const started = page.waitForRequest((r) =>
        r.method() === "POST" && new URL(r.url()).pathname === "/api/documents"
    );
    const loaded = page.waitForResponse("**/api/documents/*/settings");
    try {
        await win.locator('[data-notes-field="title"]').fill("Paper during creation");
        await started;
        await openMoreMenuItem(win, page, "page-setup");
        await landscape.click();
        await margin.fill("37");
        assert(await save.isDisabled());
    } finally {
        release.resolve();
    }
    const response = await loaded;
    assert(response.ok());
    await response.finished();
    await stableLayout(page);
    assertEquals(await margin.inputValue(), "37");
    assertEquals(await landscape.getAttribute("aria-checked"), "true");
    const geo = await measurePageMode(page);
    assertSheetStack([geo.sheets[0]], "first save preview", {
        expectedDims: physicalPaperDimensions("a4", "landscape"), scale: geo.scale,
    });
    await save.click();
    await drawer.waitFor({ state: "hidden" });
    const settings = await apiRequest<{ marginTopMm: number; orientation: string }>(
        page, new URL(response.url()).pathname,
    );
    assertEquals([settings.orientation, settings.marginTopMm], ["landscape", 37]);

    const message = "Paper settings unavailable";
    await page.route("**/api/documents/" + other.id + "/settings", (route) =>
        route.request().method() === "GET"
            ? route.fulfill({ status: 500, json: { status: false, message } })
            : route.continue()
    );
    await win.locator('[data-document-id="' + other.id + '"] h4 button').click();
    await openMoreMenuItem(win, page, "page-setup");
    const error = page.getByText(message, { exact: true });
    await error.waitFor({ state: "attached" });
    assertEquals(await landscape.getAttribute("aria-checked"), "false");
    assert((await margin.inputValue()) !== "37");
    await margin.fill("31");
    await save.click();
    await drawer.waitFor({ state: "hidden" });
    await openMoreMenuItem(win, page, "page-setup");
    assertEquals(await margin.inputValue(), "31");
    assertEquals(await error.count(), 0);
});

test("#147: production page layout, paper settings and responsive matrix", async () => {
    await using harness = await openE2eHarness();
    const { origin } = harness;
    await using session = await openAuthenticatedPage(harness, {
        username: "vertical_consumer_147",
        displayName: "Vertical consumer",
        contextOptions: {
            viewport: { width: 1440, height: 900 },
            reducedMotion: "reduce",
        },
        beforeGoto: async ({ context }) => {
            const res = await context.request.patch(
                `${origin}/api/preferences`,
                {
                    headers: { Origin: origin },
                    data: { theme: "light" },
                },
            );
            assert(res.ok(), await res.text());
        },
    });
    const { context, page } = session;
    const evidenceDir = process.env["E2E_EVIDENCE_DIR"]
        ? await createEvidenceDirectory("document-vertical-layout")
        : undefined;
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const created = await apiRequest<DocumentDto>(
        page,
        "/api/documents",
        "POST",
        {
            title: "Vertical consumer #147",
            body: "Image fixture will be attached.",
        },
    );
    const asset = await uploadFixtureImage(page, created.id);
    const initialBody =
        `FIRSTPAGEGLYPH147\n\n<!-- pagebreak -->\n\nSECONDPAGEGLYPH147\n\n![page image](asset://${asset.assetId})\n\n<!-- pagebreak -->\n\nTHIRDPAGEGLYPH147`;
    const doc = await apiRequest<DocumentDto>(
        page,
        `/api/documents/${created.id}`,
        "PATCH",
        { body: initialBody, version: created.version },
    );

    await openNoteRows(page);
    await page.locator(`[data-document-id="${doc.id}"] h4 button`).click();
    const win = libraryPanel(page);
    const editor = win.locator(".ProseMirror");
    await editor.waitFor();
    const originalEditor = await editor.elementHandle();
    assert(originalEditor);

    const assertSameEditorMounted = async (message: string) => {
        assert(
            await originalEditor.evaluate((n) =>
                n === document.querySelector(".ProseMirror")
            ),
            message,
        );
        assertEquals(await win.locator(".ProseMirror").count(), 1);
    };

    const contentPatches: string[] = [];
    page.on("request", (req) => {
        if (
            req.method() === "PATCH" &&
            new URL(req.url()).pathname === `/api/documents/${doc.id}`
        ) contentPatches.push(req.postData() ?? "");
    });

    await switchDocumentMode(win, "page");
    await page.waitForFunction(() =>
        document.querySelector(".pagination-viewport")
            ?.getAttribute("data-page-count") === "3"
    );
    await stableLayout(page);
    await assertSameEditorMounted(
        "switching to page mode retains the original rich editor",
    );

    const initialGeo = await measurePageMode(page, true);
    const initialTypography = initialGeo.typography!;
    assertEquals(initialGeo.pageCount, 3);
    assert(
        initialGeo.scale > 0 && initialGeo.scale <= 1,
        "the initial paper scale is positive and does not enlarge pages",
    );
    assert(initialTypography.fontToken.length > 0);
    assertEquals(
        initialTypography.fontSize,
        initialTypography.fontToken,
        "the editor uses the configured body-size token",
    );
    assertEquals(initialGeo.sheets.length, 3);
    assertSheetStack(initialGeo.sheets, "initial", { strictX: true });
    assert(
        initialGeo.scrollHeight > initialGeo.clientHeight,
        "the document scroll area provides vertical page access",
    );
    assert(
        initialGeo.documentWidth <= initialGeo.viewportWidth + 1,
        "the document does not overflow horizontally",
    );
    assert(
        !["scroll", "auto"].includes(initialGeo.innerOverflowY) ||
            initialGeo.innerScrollHeight <= initialGeo.innerClientHeight + 1,
        "the pagination viewport does not add a competing vertical scroll",
    );

    const scrollArea = win.locator(".document-editor-scroll-area");
    await scrollArea.evaluate((el) => {
        (el as HTMLElement).scrollTop = 0;
    });
    const scrollBox = await scrollArea.boundingBox();
    assert(scrollBox);
    await page.mouse.move(
        scrollBox.x + scrollBox.width / 2,
        scrollBox.y + scrollBox.height / 2,
    );
    const pagePitch = initialGeo.sheets[1].y - initialGeo.sheets[0].y;

    await page.mouse.wheel(0, pagePitch);
    await waitForParagraphInScrollView(page, "SECONDPAGEGLYPH147").catch(
        async (error: unknown) => {
            console.error(
                "Wheel geometry",
                await page.evaluate(() => {
                    const area = document.querySelector<HTMLElement>(
                        ".document-editor-scroll-area",
                    )!;
                    const box = area.getBoundingClientRect();
                    return {
                        area: box.toJSON(),
                        scrollTop: area.scrollTop,
                        scrollHeight: area.scrollHeight,
                        paragraphs: [
                            ...document.querySelectorAll(".ProseMirror p"),
                        ].map((node) => ({
                            text: node.textContent,
                            rect: node.getBoundingClientRect().toJSON(),
                        })),
                        target: document.elementFromPoint(
                            box.x + box.width / 2,
                            box.y + box.height / 2,
                        )?.outerHTML.slice(0, 300),
                    };
                }),
            );
            throw error;
        },
    );
    await stableLayout(page);
    const paragraph = (marker: string) =>
        win.locator(".ProseMirror p").filter({ hasText: marker });
    const assertInScrollBox = async (marker: string, msg: string) => {
        const box = await paragraph(marker).boundingBox();
        assert(box);
        assert(
            box.y + box.height > scrollBox.y &&
                box.y < scrollBox.y + scrollBox.height,
            msg,
        );
    };
    await assertInScrollBox(
        "SECONDPAGEGLYPH147",
        "real wheel input reaches the second page",
    );
    await page.mouse.wheel(0, pagePitch);
    await waitForParagraphInScrollView(page, "THIRDPAGEGLYPH147");
    await stableLayout(page);
    await assertInScrollBox(
        "THIRDPAGEGLYPH147",
        "a second real wheel reaches the third page",
    );

    await win.locator(".ProseMirror img[src]").evaluate(async (img) => {
        await (img as HTMLImageElement).decode();
    });
    assertInsidePaper(
        await captureGlyphGeometry(page, THREE_PAGE_MARKERS, true),
    );
    if (evidenceDir) {
        await page.screenshot({
            path: `${evidenceDir}/three-pages.png`,
            fullPage: true,
        });
    }

    const firstParagraph = paragraph("FIRSTPAGEGLYPH147");
    const secondParagraph = paragraph("SECONDPAGEGLYPH147");

    await clickIntoEditor(secondParagraph);
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+ArrowRight");
    await stableLayout(page);
    const selectionBeforeGap = await selectionSnapshot(page);
    assert(selectionBeforeGap.text.length > 0);
    await scrollArea.evaluate((el) => {
        const scroll = el as HTMLElement;
        const sheets = [...scroll.querySelectorAll(".pagination-sheet")].map(
            (s) => s.getBoundingClientRect(),
        );
        if (sheets.length < 3) throw new Error("Three paper sheets required");
        const bounds = scroll.getBoundingClientRect();
        scroll.scrollTop += (sheets[1].bottom + sheets[2].top) / 2 -
            (bounds.top + bounds.height / 2);
    });
    await stableLayout(page);
    const gap = await page.evaluate(() => {
        const scroll = document.querySelector<HTMLElement>(
            ".document-editor-scroll-area",
        );
        if (!scroll) return null;
        const bounds = scroll.getBoundingClientRect();
        const sheets = [...scroll.querySelectorAll(".pagination-sheet")].map(
            (s) => s.getBoundingClientRect(),
        );
        for (let i = 1; i < sheets.length; i++) {
            const y = (sheets[i - 1].bottom + sheets[i].top) / 2;
            if (y > bounds.top && y < bounds.bottom) {
                return { x: (sheets[i - 1].left + sheets[i - 1].right) / 2, y };
            }
        }
        return null;
    });
    assert(gap, "a real paper gap is positioned within the scroll view");
    await page.mouse.click(gap.x, gap.y);
    await stableLayout(page);
    assertEquals(
        await selectionSnapshot(page),
        selectionBeforeGap,
        "clicking the gap does not move the editor selection",
    );
    assertEquals(
        contentPatches,
        [],
        "initial page layout, scrolling and gap interaction do not PATCH content",
    );

    const waitDoc = (accepts: (d: DocumentDto) => boolean) =>
        waitForDocument(page, doc.id, accepts);
    await clickIntoEditor(firstParagraph);
    await page.keyboard.press("End");
    await page.keyboard.insertText(" LAYOUTHISTORY147");
    await flushEditorSave(page);
    const settingsBaseline = await waitDoc((d) => d.body.includes("LAYOUTHISTORY147"));
    await win.locator('.document-save-status[data-status="saved"]')
        .waitFor({ state: "attached" });
    await stableLayout(page);
    await page.keyboard.press("Shift+ArrowLeft");
    await stableLayout(page);
    const selectionBeforeSettings = await selectionSnapshot(page);
    assert(
        selectionBeforeSettings.text.length > 0,
        `expected non-empty selection before settings: ${
            JSON.stringify(selectionBeforeSettings)
        }`,
    );
    const contentPatchCountBeforeSettings = contentPatches.length;

    // Live-preview landscape orientation before saving, roll back on cancel, and reset on reopen.
    await openMoreMenuItem(win, page, "page-setup");
    const previewDialog = page.locator('[data-notes-drawer="paper-settings"]');
    await previewDialog.locator('#paper-orientation-select [role="radio"]')
        .nth(1).click();
    await stableLayout(page);
    const previewGeo = await measurePageMode(page);
    assertSheetStack([previewGeo.sheets[0]], "live preview landscape", {
        expectedDims: physicalPaperDimensions("a4", "landscape"),
        scale: previewGeo.scale,
    });
    await previewDialog.locator('footer button[type="button"]').click();
    await previewDialog.waitFor({ state: "hidden" });
    await stableLayout(page);
    const rolledBackGeo = await measurePageMode(page);
    assertSheetStack([rolledBackGeo.sheets[0]], "rollback after cancel", {
        expectedDims: physicalPaperDimensions("a4", "portrait"),
        scale: rolledBackGeo.scale,
    });
    await openMoreMenuItem(win, page, "page-setup");
    const reopenedDialog = page.locator('[data-notes-drawer="paper-settings"]');
    assertEquals(
        await reopenedDialog.locator('#paper-orientation-select [role="radio"]')
            .nth(0).getAttribute("aria-checked"),
        "true",
    );
    await reopenedDialog.locator('footer button[type="button"]').click();
    await reopenedDialog.waitFor({ state: "hidden" });
    await stableLayout(page);

    // Block handle in page mode must stay inside the paper left margin.
    const handlePBox = await firstParagraph.boundingBox();
    assert(handlePBox, "expected bounding box for first paragraph");
    await page.mouse.move(handlePBox.x + 20, handlePBox.y + 8);
    const pageBlockHandle = win.locator(".editor-block-handle");
    await pageBlockHandle.waitFor();
    const handleBounds = await page.evaluate(() => {
        const h = document.querySelector<HTMLElement>(
            ".editor-block-handle",
        )!.getBoundingClientRect();
        const sheet = document.querySelector<HTMLElement>(
            ".pagination-sheet",
        )!.getBoundingClientRect();
        const p = document.querySelector<HTMLElement>(
            ".ProseMirror p",
        )!.getBoundingClientRect();
        return {
            handleLeft: Math.round(h.left),
            handleRight: Math.round(h.right),
            sheetLeft: Math.round(sheet.left),
            pLeft: Math.round(p.left),
        };
    });
    assert(
        handleBounds.handleLeft >= handleBounds.sheetLeft,
        `Expected block handle inside paper left edge: ${JSON.stringify(handleBounds)}`,
    );
    assert(
        handleBounds.handleRight <= handleBounds.pLeft + 2,
        `Expected block handle left of paragraph text: ${JSON.stringify(handleBounds)}`,
    );

    async function setPaper(size: PaperSize, orientation: Orientation) {
        await openMoreMenuItem(win, page, "page-setup");
        const dialog = page.getByRole("dialog");
        const pick = (group: string, option: string) =>
            dialog.getByRole("radiogroup", { name: group, exact: true })
                .getByRole("radio", { name: option, exact: true }).click();
        await pick("纸张规格", size === "a4" ? "A4" : "US Letter");
        await pick("版面方向", orientation === "portrait" ? "纵向" : "横向");
        await dialog.locator('button[type="submit"]').click();
        await dialog.waitFor({ state: "hidden" });
        await stableLayout(page);
        await assertSameEditorMounted(
            "paper changes keep the same rich editor mounted",
        );
        const geo = await measurePageMode(page);
        assertEquals(geo.sheets.length, 3);
        const expectedDims = physicalPaperDimensions(size, orientation);
        assertSheetStack([geo.sheets[0]], `${size} ${orientation}`, {
            expectedDims,
            scale: geo.scale,
        });
        await editor.focus();
        assertEquals(
            await selectionSnapshot(page),
            selectionBeforeSettings,
            "paper settings preserve the editor selection",
        );
        const persisted = await apiRequest<DocumentDto>(
            page,
            `/api/documents/${doc.id}`,
        );
        assertEquals(persisted.body, settingsBaseline.body);
        assertEquals(persisted.version, settingsBaseline.version);
        await win.locator('.document-save-status[data-status="saved"]')
            .waitFor({ state: "attached" });
    }

    const responsiveViewports = [
        { width: 390, height: 844 },
        { width: 768, height: 1024 },
        { width: 1024, height: 768 },
        { width: 1440, height: 900 },
    ] as const;
    const paperMatrix: ReadonlyArray<[PaperSize, Orientation]> = [
        ["a4", "portrait"],
        ["a4", "landscape"],
        ["letter", "portrait"],
        ["letter", "landscape"],
    ];

    const matrixContext = await harness.newContext({
        viewport: responsiveViewports[0],
        reducedMotion: "reduce",
        storageState: { cookies: await context.cookies(), origins: [] },
    });
    try {
        const matrixPage = await matrixContext.newPage();
        await matrixPage.goto(harness.origin + "/");
        await openNoteRows(matrixPage);
        await matrixPage.locator(`[data-document-id="${doc.id}"] h4 button`)
            .click();
        await matrixPage.locator(".ProseMirror").waitFor();
        await switchDocumentMode(matrixPage, "page");

        for (let i = 0; i < paperMatrix.length; i++) {
            const [size, orientation] = paperMatrix[i];
            // Reset the independent responsive host while changing the paper.
            // Reload only after the settings have persisted.
            await Promise.all([
                setPaper(size, orientation),
                i > 0 && matrixPage.setViewportSize(responsiveViewports[0]),
            ]);
            const expectedDims = physicalPaperDimensions(size, orientation);

            if (i > 0) {
                await matrixPage.reload();
                if (
                    new URL(matrixPage.url()).searchParams.get("doc") === doc.id
                ) {
                    await matrixPage.locator(".ProseMirror").waitFor();
                } else {
                    await openNoteRows(matrixPage);
                    await matrixPage.locator(
                        `[data-document-id="${doc.id}"] h4 button`,
                    ).click();
                    await matrixPage.locator(".ProseMirror").waitFor();
                }
                await switchDocumentMode(matrixPage, "page");
            }

            for (const viewport of responsiveViewports) {
                if (viewport !== responsiveViewports[0]) {
                    await matrixPage.setViewportSize(viewport);
                }
                await waitForViewportAndPaper(
                    matrixPage,
                    viewport.width,
                    expectedDims,
                    3,
                );
                await stableLayout(matrixPage);
                const [geo, glyphs, editorCount] = await Promise.all([
                    measurePageMode(matrixPage, true),
                    captureGlyphGeometry(matrixPage, THREE_PAGE_MARKERS, true),
                    matrixPage.locator(".ProseMirror").count(),
                ]);
                const typography = geo.typography!;
                const label = `${viewport.width}px ${size} ${orientation}`;
                assert(
                    geo.documentWidth <= geo.viewportWidth + 1,
                    `${label} keeps document width in the viewport`,
                );
                assertEquals(geo.pageCount, 3, `${label} keeps three pages`);
                assertEquals(
                    geo.sheets.length,
                    3,
                    `${label} keeps three sheets`,
                );
                assert(
                    geo.scale > 0 && geo.scale <= 1,
                    `${label} uses a positive scale no greater than one`,
                );
                assertSheetStack(geo.sheets, label, {
                    expectedDims,
                    scale: geo.scale,
                });
                assertInsidePaper(glyphs);
                assertEquals(typography.fontToken, initialTypography.fontToken);
                assertEquals(typography.fontSize, initialTypography.fontSize);
                const expectedGlyphHeight = initialTypography.glyphHeight *
                    geo.scale / initialGeo.scale;
                assert(
                    Math.abs(typography.glyphHeight - expectedGlyphHeight) <=
                        1.25,
                    `${label} changes glyph geometry only by page zoom`,
                );
                assertEquals(
                    editorCount,
                    1,
                    `${label} uses one rich editor in its actual responsive Host`,
                );
            }
        }
    } finally {
        await matrixContext.close();
    }

    await page.bringToFront();
    assertEquals(
        contentPatches.length,
        contentPatchCountBeforeSettings,
        "paper changes and responsive reflow do not PATCH document content",
    );
    const unchanged = await waitDoc((d) =>
        d.body === settingsBaseline.body &&
        d.version === settingsBaseline.version
    );
    assert(unchanged.body.includes("LAYOUTHISTORY147"));

    // e2e-copy-ok: legacy UI control pending dedicated hook
    await win.getByRole("button", { name: "撤销", exact: true }).click();
    await flushEditorSave(page);
    await waitDoc((d) => !d.body.includes("LAYOUTHISTORY147"));
    // e2e-copy-ok: legacy UI control pending dedicated hook
    await win.getByRole("button", { name: "重做", exact: true }).click();
    await flushEditorSave(page);
    await waitDoc((d) => d.body.includes("LAYOUTHISTORY147"));
    await assertSameEditorMounted(
        "history remains usable after every paper size and orientation",
    );
    assertEquals(pageErrors, [], "the production consumer page has no errors");
});

test("Documents continuous layout: scrolled long document keeps block handle active for lower blocks", async () => {
    await using harness = await openE2eHarness();
    const { origin } = harness;
    const longBody = Array.from(
        { length: 35 },
        (_, i) =>
            `LONG_BLOCK_${String(i + 1).padStart(2, "0")}: Continuous mode long document paragraph content for testing block handle hover after scrolling past one viewport height.`,
    ).join("\n\n");
    let docId = "";
    await using session = await openAuthenticatedPage(harness, {
        username: "continuous_handle_user",
        plainAppearance: true,
        displayName: "Continuous handle user",
        contextOptions: {
            viewport: { width: 1440, height: 900 },
        },
        beforeGoto: async ({ context }) => {
            const prefRes = await context.request.patch(
                `${origin}/api/preferences`,
                {
                    headers: { Origin: origin },
                    data: { theme: "light" },
                },
            );
            assert(prefRes.ok(), await prefRes.text());
            const docRes = await context.request.post(
                `${origin}/api/documents`,
                {
                    headers: { Origin: origin },
                    data: {
                        title: "Long continuous block handle",
                        body: longBody,
                    },
                },
            );
            assert(docRes.ok(), await docRes.text());
            docId = ((await docRes.json()).data as DocumentDto).id;
        },
    });
    const { page } = session;
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await openNoteRows(page);
    await page.locator(`[data-document-id="${docId}"] h4 button`).click();
    const win = libraryPanel(page);
    const editor = win.locator(".ProseMirror");
    await editor.waitFor();

    const scrollMetrics = await page.evaluate(() => {
        const area = document.querySelector<HTMLElement>(
            ".document-editor-scroll-area",
        );
        if (!area) throw new Error("Missing .document-editor-scroll-area");
        return {
            scrollHeight: area.scrollHeight,
            clientHeight: area.clientHeight,
        };
    });
    assert(
        scrollMetrics.scrollHeight > scrollMetrics.clientHeight * 2,
        `Expected scrollable long document (>2x viewport), got ${
            JSON.stringify(scrollMetrics)
        }`,
    );

    const targetScrollTop = scrollMetrics.clientHeight + 120;
    await page.evaluate((top) => {
        const area = document.querySelector<HTMLElement>(
            ".document-editor-scroll-area",
        )!;
        area.style.scrollBehavior = "auto";
        area.scrollTop = top;
    }, targetScrollTop);
    await page.waitForFunction((expectedMin) => {
        const area = document.querySelector<HTMLElement>(
            ".document-editor-scroll-area",
        );
        return Boolean(area && area.scrollTop >= expectedMin);
    }, targetScrollTop - 2);
    await stableLayout(page);

    const boxGeometry = await page.evaluate(() => {
        const pm = document.querySelector<HTMLElement>(".ProseMirror")!;
        const paragraphs = [
            ...document.querySelectorAll<HTMLElement>(".ProseMirror p"),
        ];
        const lastP = paragraphs[paragraphs.length - 1];
        const area = document.querySelector<HTMLElement>(
            ".document-editor-scroll-area",
        )!;
        const areaRect = area.getBoundingClientRect();
        const pmRect = pm.getBoundingClientRect();
        const lastPRect = lastP.getBoundingClientRect();
        const lowerMidY = areaRect.top + areaRect.height * 0.55;
        const lowerCandidate = paragraphs.find((p) => {
            const r = p.getBoundingClientRect();
            return r.top >= lowerMidY && r.bottom <= areaRect.bottom - 16;
        });
        const targetP = lowerCandidate ?? paragraphs.find((p) => {
            const r = p.getBoundingClientRect();
            return r.top >= areaRect.top + 80 &&
                r.bottom <= areaRect.bottom - 16;
        });
        const targetRect = targetP?.getBoundingClientRect() ?? null;
        return {
            pmBottom: Math.round(pmRect.bottom),
            lastPBottom: Math.round(lastPRect.bottom),
            pmHeight: Math.round(pmRect.height),
            areaHeight: Math.round(areaRect.height),
            scrollTop: Math.round(area.scrollTop),
            targetText: targetP?.textContent?.slice(0, 13) ?? null,
            targetRect: targetRect
                ? {
                    x: targetRect.left,
                    y: targetRect.top,
                    height: targetRect.height,
                }
                : null,
        };
    });

    assert(
        boxGeometry.targetRect !== null,
        `Expected a visible paragraph in lower scroll area: ${
            JSON.stringify(boxGeometry)
        }`,
    );
    assert(
        boxGeometry.pmBottom >= boxGeometry.lastPBottom - 1,
        `Expected .ProseMirror bottom (${boxGeometry.pmBottom}) to cover last paragraph bottom (${boxGeometry.lastPBottom}): ${
            JSON.stringify(boxGeometry)
        }`,
    );

    await page.mouse.move(
        boxGeometry.targetRect.x + 24,
        boxGeometry.targetRect.y + 8,
    );
    const blockHandle = win.locator(".editor-block-handle");
    await blockHandle.waitFor({ state: "visible" });
    const handleBox = await blockHandle.boundingBox();
    assert(handleBox, "Expected bounding box for .editor-block-handle");
    assert(
        Math.abs(handleBox.y - boxGeometry.targetRect.y) <= 12,
        `Expected block handle Y (${handleBox.y}) aligned near target paragraph Y (${boxGeometry.targetRect.y})`,
    );

    await blockHandle.click();
    const blockMenu = win.locator('.editor-block-menu[role="menu"]');
    await blockMenu.waitFor({ state: "visible" });
    assert(
        await blockMenu.locator('[role="menuitem"]').count() >= 4,
        "Expected block menu items to be rendered",
    );

    assertEquals(pageErrors, [], "expected no page errors");
});
