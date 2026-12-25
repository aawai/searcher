import { writeFile } from "node:fs/promises";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { Locator, Page } from "playwright";
import type { DocumentDto } from "../../src/shared/documents.ts";
import {
    assertInsidePaper,
    captureGlyphGeometry,
    flushEditorSave,
    measurePageMode,
    openMoreMenuItem,
    stableLayout,
    waitForParagraphInScrollView,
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
    openAuthenticatedPage,
    openE2eHarness,
} from "./helpers/production-app.ts";

interface PrintFixture {
    name: string;
    body: string;
    pages: number;
    breaks: number;
    first?: string;
    last?: string;
    leading?: boolean;
    trailing?: boolean;
}

const PRINT_FIXTURES: readonly PrintFixture[] = [
    { name: "empty", body: "", pages: 1, breaks: 0 },
    {
        name: "middle",
        body:
            "PRINT_MIDDLE_FIRST_147\n\n<!-- pagebreak -->\n\nPRINT_MIDDLE_LAST_147",
        pages: 2,
        breaks: 1,
        first: "PRINT_MIDDLE_FIRST_147",
        last: "PRINT_MIDDLE_LAST_147",
    },
    {
        name: "leading",
        body: "<!-- pagebreak -->\n\nPRINT_LEADING_BODY_147",
        pages: 2,
        breaks: 1,
        first: "PRINT_LEADING_BODY_147",
        leading: true,
    },
    {
        name: "trailing",
        body: "PRINT_TRAILING_BODY_147\n\n<!-- pagebreak -->",
        pages: 2,
        breaks: 1,
        first: "PRINT_TRAILING_BODY_147",
        last: "PRINT_TRAILING_BODY_147",
        trailing: true,
    },
    {
        name: "consecutive",
        body:
            "PRINT_CONSECUTIVE_FIRST_147\n\n<!-- pagebreak -->\n\n<!-- pagebreak -->\n\nPRINT_CONSECUTIVE_LAST_147",
        pages: 3,
        breaks: 2,
        first: "PRINT_CONSECUTIVE_FIRST_147",
        last: "PRINT_CONSECUTIVE_LAST_147",
    },
];

function findParagraphRangeRect(paragraph: Locator, marker: string) {
    return paragraph.evaluate((el, needle) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            const offset = node.data.indexOf(needle);
            if (offset < 0) continue;
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + needle.length);
            const { x, y, right, height } = range.getBoundingClientRect();
            return { x, y, right, height };
        }
        return null;
    }, marker);
}

async function verifyPrintFixture(
    page: Page,
    win: Locator,
    fixture: PrintFixture,
    evidenceDir?: string,
) {
    assertEquals(await win.locator(".ProseMirror").count(), 1);
    assertEquals(
        await win.locator(".ProseMirror [data-pagebreak]").count(),
        fixture.breaks,
        `${fixture.name} retains its canonical editor breaks`,
    );
    await openMoreMenuItem(win, page, "print");
    const printRoot = page.locator(".document-print-root[data-print-active]");
    await printRoot.waitFor({ state: "attached" });
    const printLayout = await page.evaluate((f) => {
        const root = document.querySelector<HTMLElement>(
            ".document-print-root[data-print-active]",
        );
        const body = root?.querySelector<HTMLElement>(".document-print-body");
        const header = root?.querySelector<HTMLElement>(
            ".document-print-header",
        );
        if (!root || !body || !header) {
            throw new Error("The prepared print document is unavailable");
        }
        const breaks = [
            ...root.querySelectorAll<HTMLElement>(".document-print-pagebreak"),
        ];
        const findLeaf = (marker?: string) =>
            marker
                ? [...body.querySelectorAll<HTMLElement>("*")].find((el) =>
                    el.children.length === 0 &&
                    el.textContent?.includes(marker)
                ) ?? null
                : null;
        const first = findLeaf(f.first);
        const last = findLeaf(f.last);
        const before = (left: Element | null, right: Element) =>
            !!left &&
            !!(left.compareDocumentPosition(right) &
                Node.DOCUMENT_POSITION_FOLLOWING);
        return {
            gapCount: root.querySelectorAll(".pagination-gap").length,
            breakCount: breaks.length,
            firstBeforeAllBreaks: f.leading || !first
                ? true
                : breaks.every((node) => before(first, node)),
            allBreaksBeforeLast: f.trailing || !last
                ? true
                : breaks.every((node) => before(node, last)),
            leadingBreakBeforeTitle: f.leading
                ? root.firstElementChild === breaks[0] &&
                    before(breaks[0] ?? null, header)
                : true,
            trailingBreakAfterContent: f.trailing
                ? before(last, breaks[breaks.length - 1] ?? header)
                : true,
        };
    }, fixture);
    assertEquals(printLayout.gapCount, 0, "print clones omit page gaps");
    assertEquals(printLayout.breakCount, fixture.breaks);
    assert(
        printLayout.firstBeforeAllBreaks,
        `${fixture.name} keeps breaks after its first canonical content`,
    );
    assert(
        printLayout.allBreaksBeforeLast,
        `${fixture.name} keeps breaks before its last canonical content`,
    );
    assert(
        printLayout.leadingBreakBeforeTitle,
        "a leading canonical break remains before the print title",
    );
    assert(
        printLayout.trailingBreakAfterContent,
        "a trailing canonical break remains after document content",
    );
    const pdf = await page.pdf({
        preferCSSPageSize: true,
        printBackground: true,
    });
    assert(pdf.byteLength > 0, `${fixture.name} produces a nonempty PDF`);
    if (evidenceDir) {
        await writeFile(`${evidenceDir}/${fixture.name}.pdf`, pdf);
    }
    await page.evaluate(() =>
        globalThis.dispatchEvent(new Event("afterprint"))
    );
    await printRoot.waitFor({ state: "detached" });
    assertEquals(
        await page.locator("style[data-document-print-settings]").count(),
        0,
        "print settings are cleaned up after each generated PDF",
    );
}

test("#147: page-mode editing, pagebreak history and cross-page clipboard", async () => {
    await using harness = await openE2eHarness();
    const { origin } = harness;
    let docId = "";
    const initialBody =
        "FIRSTPAGEGLYPH147\n\n<!-- pagebreak -->\n\nSECONDPAGEGLYPH147\n\n<!-- pagebreak -->\n\nTHIRDPAGEGLYPH147";
    await using session = await openAuthenticatedPage(harness, {
        username: "vertical_editing_147",
        displayName: "Vertical editing",
        contextOptions: {
            viewport: { width: 1440, height: 900 },
            reducedMotion: "reduce",
            permissions: ["clipboard-read", "clipboard-write"],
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
                        title: "Vertical editing #147",
                        body: initialBody,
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

    await switchDocumentMode(win, "page");
    await page.waitForFunction(() =>
        document.querySelector(".pagination-viewport")
            ?.getAttribute("data-page-count") === "3"
    );
    await stableLayout(page);

    const paragraph = (marker: string) =>
        win.locator(".ProseMirror p").filter({ hasText: marker });
    const firstParagraph = paragraph("FIRSTPAGEGLYPH147");
    const secondParagraph = paragraph("SECONDPAGEGLYPH147");
    const thirdParagraph = paragraph("THIRDPAGEGLYPH147");
    const scrollArea = win.locator(".document-editor-scroll-area");
    const waitDoc = (accepts: (d: DocumentDto) => boolean) =>
        waitForDocument(page, docId, accepts);

    const waitBreaks = (n: number) =>
        waitDoc((d) =>
            (d.body.match(/<!-- pagebreak -->/g)?.length ?? 0) === n
        );
    for (
        const [target, moveKey, deleteKey] of [
            [firstParagraph, "End", "Delete"],
            [secondParagraph, "Home", "Backspace"],
        ] as const
    ) {
        await clickIntoEditor(target);
        await page.keyboard.press(moveKey);
        await page.keyboard.press(deleteKey);
        if (await editor.locator("[data-pagebreak]").count() === 2) {
            await page.keyboard.press(deleteKey);
        }
        await flushEditorSave(page);
        await waitBreaks(1);
        await page.keyboard.press("Control+z");
        await flushEditorSave(page);
        await waitBreaks(2);
        await page.keyboard.press("Control+y");
        await flushEditorSave(page);
        await waitBreaks(1);
        await page.keyboard.press("Control+z");
        await flushEditorSave(page);
        await waitBreaks(2);
    }

    await clickIntoEditor(firstParagraph);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("ENTERBLOCK147");
    await flushEditorSave(page);
    await waitDoc((d) => d.body.includes("ENTERBLOCK147"));
    await page.keyboard.press("Control+z");
    await flushEditorSave(page);
    await waitDoc((d) => !d.body.includes("ENTERBLOCK147"));
    await page.keyboard.press("Control+y");
    await flushEditorSave(page);
    await waitDoc((d) => d.body.includes("ENTERBLOCK147"));

    // Cross-page drag selection, copy, paste, and undo.
    await scrollArea.evaluate((el) => {
        (el as HTMLElement).scrollTop = 0;
    });
    await stableLayout(page);
    const startRange = await findParagraphRangeRect(
        firstParagraph,
        "FIRSTPAGEGLYPH147",
    );
    assert(startRange, "the first page text has a real glyph range");
    await page.mouse.move(
        startRange.x + 2,
        startRange.y + startRange.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
        startRange.x + 30,
        startRange.y + startRange.height / 2,
        { steps: 3 },
    );
    await stableLayout(page);
    const dragDistance = await thirdParagraph.evaluate(
        (el, firstTop) => el.getBoundingClientRect().top - firstTop,
        startRange.y,
    );
    await page.mouse.wheel(0, dragDistance);
    await waitForParagraphInScrollView(page, "THIRDPAGEGLYPH147", true);
    await stableLayout(page);
    const endRange = await findParagraphRangeRect(
        thirdParagraph,
        "THIRDPAGEGLYPH147",
    );
    assert(endRange, "the third page text has a real glyph range");
    await page.mouse.move(
        endRange.right + 2,
        endRange.y + endRange.height / 2,
        { steps: 8 },
    );
    await page.mouse.up();
    await stableLayout(page);

    const draggedText = await page.evaluate(() =>
        globalThis.getSelection()?.toString() ?? ""
    );
    for (
        const [needle, msg] of [
            ["FIRST", "drag selection starts on page one"],
            ["SECONDPAGEGLYPH147", "drag selection traverses page two"],
            ["THIRDPAGEGLYPH147", "drag selection reaches page three"],
        ] as const
    ) assert(draggedText.includes(needle), msg);

    await page.keyboard.press("Control+c");
    const copiedText = await page.evaluate(() =>
        navigator.clipboard.readText()
    );
    for (const needle of ["FIRST", "SECONDPAGEGLYPH147", "THIRDPAGEGLYPH147"]) {
        assert(copiedText.includes(needle));
    }
    await editor.focus();
    await page.keyboard.press("Control+End");
    await stableLayout(page);
    assert(
        await page.evaluate(() => globalThis.getSelection()?.isCollapsed),
        "paste starts at a collapsed document-end caret",
    );
    await page.keyboard.press("Control+v");
    await flushEditorSave(page);
    await waitDoc((d) => (d.body.match(/THIRDPAGEGLYPH147/g)?.length ?? 0) > 1);
    await page.keyboard.press("Control+z");
    await flushEditorSave(page);
    await waitDoc((d) =>
        (d.body.match(/THIRDPAGEGLYPH147/g)?.length ?? 0) === 1
    );

    assertEquals(pageErrors, [], "the editing page has no errors");
});

test("#147: oversized table row pagination and print PDF flow", async () => {
    await using harness = await openE2eHarness();
    const { origin } = harness;
    let docId = "";
    await using session = await openAuthenticatedPage(harness, {
        username: "vertical_print_147",
        displayName: "Vertical print",
        contextOptions: {
            viewport: { width: 1440, height: 900 },
            reducedMotion: "reduce",
        },
        beforeGoto: async ({ context }) => {
            await context.addInitScript(() => {
                // Keep the real prepared print DOM available for PDF capture in headless Chromium.
                globalThis.print = () => {};
            });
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
                        title: "Vertical print #147",
                        body: "Print fixture seed.",
                    },
                },
            );
            assert(docRes.ok(), await docRes.text());
            docId = ((await docRes.json()).data as DocumentDto).id;
        },
    });
    const { page } = session;
    const evidenceDir = process.env["E2E_EVIDENCE_DIR"]
        ? await createEvidenceDirectory("document-vertical-print")
        : undefined;
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await openNoteRows(page);
    await page.locator(`[data-document-id="${docId}"] h4 button`).click();
    const win = libraryPanel(page);
    const editor = win.locator(".ProseMirror");
    await editor.waitFor();

    const waitDoc = (accepts: (d: DocumentDto) => boolean) =>
        waitForDocument(page, docId, accepts);

    async function loadSourceInPageMode(
        markdown: string,
        expectedPages?: number,
    ) {
        await switchDocumentMode(win, "source");
        const source = win.locator('[data-notes-field="source"]');
        await source.waitFor();
        await source.fill(markdown);
        await switchDocumentMode(win, "page");
        if (expectedPages === undefined) {
            await page.waitForFunction(() =>
                !!document.querySelector(
                    '[data-pagination-mode="page"][data-page-count]',
                )
            );
        } else {
            await page.waitForFunction((pages) => {
                const vp = document.querySelector<HTMLElement>(
                    ".pagination-viewport",
                );
                return vp?.dataset.mode === "page" &&
                    vp.dataset.pageCount === String(pages);
            }, expectedPages);
        }
        const saved = await waitDoc((d) =>
            markdown.length === 0
                ? d.body.trim().length === 0
                : d.body === markdown
        );
        assertEquals(saved.body, markdown);
        await stableLayout(page);
    }

    const repeatedTallCell =
        "Tall cell keeps its canonical editable text across physical pages. ";
    const tallRowBody =
        "# One tall editable row\n\n| Short | Tall |\n| --- | --- |\n| Short cell | " +
        repeatedTallCell.repeat(160) +
        " |\n| NEXT_ROW_147 | Text after the tall row |\n\nEND_DOCUMENT_147";
    await loadSourceInPageMode(tallRowBody);
    assertEquals(
        await win.locator(".ProseMirror table tr:not(.pagination-gap-row)")
            .count(),
        3,
    );
    const renderedTallText = await win.locator(".ProseMirror td")
        .filter({ hasText: repeatedTallCell.trim() }).textContent() ?? "";
    assertEquals(
        renderedTallText.split(repeatedTallCell.trim()).length - 1,
        160,
        "the entire oversized cell remains rendered",
    );
    const editorText = await editor.textContent() ?? "";
    for (
        const [needle, msg] of [
            [
                "NEXT_ROW_147",
                "content in the row after the oversized cell remains rendered",
            ],
            [
                "Text after the tall row",
                "the complete next row remains rendered",
            ],
            ["END_DOCUMENT_147", "content after the table remains rendered"],
        ] as const
    ) assert(editorText.includes(needle), msg);

    const tallPageCount = Number(
        await win.locator(".pagination-viewport").getAttribute(
            "data-page-count",
        ),
    );
    assert(tallPageCount > 1, "the tall row flows through multiple papers");
    const tallMarkers = [repeatedTallCell, "NEXT_ROW_147", "END_DOCUMENT_147"];
    const tallGeo = await captureGlyphGeometry(
        page,
        tallMarkers,
        false,
        repeatedTallCell,
    );
    assertInsidePaper(tallGeo);
    assert(
        tallGeo.textRects[repeatedTallCell].length > 20,
        "the tall-cell range spans many real rendered line boxes",
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => {
        if (globalThis.innerWidth !== 390) return false;
        const frame = document.querySelector<HTMLElement>(
            '[data-window-id="notes"]',
        );
        if (!frame) return true;
        const rect = frame.getBoundingClientRect();
        return rect.width > 0 && rect.right <= 391;
    });
    await stableLayout(page);
    const tallMobile = await measurePageMode(page);
    assert(
        tallMobile.documentWidth <= tallMobile.viewportWidth + 1,
        "the tall row does not create document-level horizontal overflow",
    );
    assertInsidePaper(
        await captureGlyphGeometry(
            page,
            tallMarkers,
            false,
            repeatedTallCell,
        ),
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(() => globalThis.innerWidth === 1440);
    await stableLayout(page);

    if (evidenceDir) {
        await page.screenshot({
            path: `${evidenceDir}/oversized-row.png`,
            fullPage: true,
        });
    }

    for (const fixture of PRINT_FIXTURES) {
        await loadSourceInPageMode(fixture.body, fixture.pages);
        await verifyPrintFixture(page, win, fixture, evidenceDir);
    }
    if (evidenceDir) {
        await page.screenshot({
            path: `${evidenceDir}/print-fixtures.png`,
            fullPage: true,
        });
    }
    assertEquals(pageErrors, [], "the print consumer page has no errors");
});
