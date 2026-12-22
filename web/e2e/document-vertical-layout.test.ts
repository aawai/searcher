import { assert, assertEquals } from "@std/assert";
import type { BrowserContext, Locator, Page } from "playwright";
import type { DocumentDto } from "../../src/shared/documents.ts";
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
    type E2eHarness,
    openE2eHarness,
    registerUser,
} from "./helpers/production-app.ts";

type PaperSize = "a4" | "letter";
type Orientation = "portrait" | "landscape";

interface ElementRect {
    x: number;
    y: number;
    right: number;
    bottom: number;
}

interface SheetBox {
    x: number;
    y: number;
    width: number;
    height: number;
}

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

const THREE_PAGE_MARKERS = [
    "FIRSTPAGEGLYPH147",
    "SECONDPAGEGLYPH147",
    "THIRDPAGEGLYPH147",
];

function physicalPaperDimensions(size: PaperSize, orientation: Orientation) {
    const portrait = size === "a4"
        ? { width: 210 * 96 / 25.4, height: 297 * 96 / 25.4 }
        : { width: 215.9 * 96 / 25.4, height: 279.4 * 96 / 25.4 };
    return orientation === "portrait"
        ? portrait
        : { width: portrait.height, height: portrait.width };
}

async function stableLayout(page: Page): Promise<void> {
    await page.evaluate(async () => {
        await document.fonts.ready;
        // Pagination may schedule another reflow after applying decorations;
        // observe convergence across 3 unchanged animation frames.
        const deadline = performance.now() + 10_000;
        let previous = "";
        let unchanged = 0;
        while (performance.now() < deadline) {
            await new Promise<void>((r) => requestAnimationFrame(() => r()));
            const vp = document.querySelector<HTMLElement>(
                ".pagination-viewport",
            );
            const rect = vp?.getBoundingClientRect();
            const sig = JSON.stringify({
                mode: vp?.dataset.paginationMode,
                pages: vp?.dataset.pageCount,
                decorations: vp?.dataset.decorationSignature,
                width: rect?.width,
                height: rect?.height,
                zoom: vp ? getComputedStyle(vp).zoom : null,
            });
            const ready = !vp || vp.dataset.paginationMode !== "page" ||
                Number(vp.dataset.pageCount) > 0;
            unchanged = ready && sig === previous ? unchanged + 1 : 0;
            if (unchanged >= 3) return;
            previous = sig;
        }
        throw new Error(`Pagination layout did not converge: ${previous}`);
    });
}

function measurePageMode(page: Page, includeTypography = false) {
    return page.evaluate((withTypo) => {
        const scroll = document.querySelector<HTMLElement>(
            ".document-editor-scroll-area",
        );
        const vp = document.querySelector<HTMLElement>(".pagination-viewport");
        if (!scroll || !vp) {
            throw new Error("The document scroll area is unavailable");
        }
        const zoom = Number.parseFloat(getComputedStyle(vp).zoom);
        let typography: {
            fontToken: string;
            fontSize: string;
            glyphHeight: number;
        } | null = null;
        if (withTypo) {
            const editor = document.querySelector<HTMLElement>(".ProseMirror");
            if (!editor) throw new Error("The rich editor is unavailable");
            const walker = document.createTreeWalker(
                editor,
                NodeFilter.SHOW_TEXT,
            );
            let glyphRange: Range | null = null;
            while (walker.nextNode()) {
                const node = walker.currentNode as Text;
                const offset = node.data.indexOf("FIRSTPAGEGLYPH147");
                if (offset < 0) continue;
                glyphRange = document.createRange();
                glyphRange.setStart(node, offset);
                glyphRange.setEnd(node, offset + "FIRSTPAGEGLYPH147".length);
                break;
            }
            if (!glyphRange) {
                throw new Error("The first-page glyph is unavailable");
            }
            const root = getComputedStyle(document.documentElement);
            const raw = root.getPropertyValue("--font-body-size").trim();
            typography = {
                fontToken: raw.endsWith("rem")
                    ? `${parseFloat(raw) * parseFloat(root.fontSize)}px`
                    : raw,
                fontSize: getComputedStyle(editor).fontSize,
                glyphHeight: glyphRange.getBoundingClientRect().height,
            };
        }
        return {
            scale: Number.isFinite(zoom) && zoom > 0 ? zoom : 1,
            pageCount: Number(vp.dataset.pageCount ?? "0"),
            sheets: [...document.querySelectorAll(".pagination-sheet")].map(
                (s) => {
                    const { x, y, width, height } = s.getBoundingClientRect();
                    return { x, y, width, height };
                },
            ),
            scrollHeight: scroll.scrollHeight,
            clientHeight: scroll.clientHeight,
            scrollTop: scroll.scrollTop,
            innerOverflowY: getComputedStyle(vp).overflowY,
            innerScrollHeight: vp.scrollHeight,
            innerClientHeight: vp.clientHeight,
            documentWidth: document.documentElement.scrollWidth,
            viewportWidth: innerWidth,
            typography,
        };
    }, includeTypography);
}

function captureGlyphGeometry(
    page: Page,
    markers: string[],
    image = false,
    wholeTextFor?: string,
) {
    return page.evaluate(({ markers, image, wholeTextFor }) => {
        const editor = document.querySelector<HTMLElement>(".ProseMirror");
        const vp = document.querySelector<HTMLElement>(".pagination-viewport");
        if (!editor) throw new Error("The rich editor is unavailable");
        if (!vp) throw new Error("The paper viewport is unavailable");
        const sheets = [...document.querySelectorAll(".pagination-sheet")].map(
            (sheet) => {
                const { x, y, width, height } = sheet.getBoundingClientRect();
                return {
                    x,
                    y,
                    right: x + width,
                    bottom: y + height,
                    width,
                    height,
                };
            },
        );
        const textRects = Object.fromEntries(markers.map((marker) => {
            const walker = document.createTreeWalker(
                editor,
                NodeFilter.SHOW_TEXT,
            );
            let found: Text | null = null;
            let offset = -1;
            while (walker.nextNode()) {
                const node = walker.currentNode as Text;
                offset = node.data.indexOf(marker);
                if (offset >= 0) {
                    found = node;
                    break;
                }
            }
            if (!found) return [marker, []];
            const range = document.createRange();
            range.setStart(found, marker === wholeTextFor ? 0 : offset);
            range.setEnd(
                found,
                marker === wholeTextFor ? found.length : offset + marker.length,
            );
            return [
                marker,
                [...range.getClientRects()].map(({ x, y, right, bottom }) => ({
                    x,
                    y,
                    right,
                    bottom,
                })),
            ];
        }));
        const img = image
            ? editor.querySelector<HTMLImageElement>("img[src]")
            : null;
        const imageRect = img
            ? (({ x, y, right, bottom }) => ({ x, y, right, bottom }))(
                img.getBoundingClientRect(),
            )
            : null;
        const zoom = Number.parseFloat(getComputedStyle(vp).zoom);
        return {
            sheets,
            textRects,
            imageRect,
            scale: Number.isFinite(zoom) && zoom > 0 ? zoom : 1,
        };
    }, { markers, image, wholeTextFor });
}

function assertInsidePaper(
    geometry: Awaited<ReturnType<typeof captureGlyphGeometry>>,
    marginMm = 20,
) {
    const margin = marginMm * 96 / 25.4 * geometry.scale;
    const withinSheet = (r: ElementRect) =>
        geometry.sheets.some((s) =>
            r.x >= s.x + margin - 2 && r.right <= s.right - margin + 2 &&
            r.y >= s.y + margin - 2 && r.bottom <= s.bottom - margin + 2
        );
    for (const [marker, rects] of Object.entries(geometry.textRects)) {
        assert(rects.length > 0, `rendered text exists for ${marker}`);
        for (const rect of rects) {
            assert(
                withinSheet(rect),
                `glyphs for ${marker} stay within a paper's content area: ${
                    JSON.stringify({
                        rect,
                        sheets: geometry.sheets,
                        scale: geometry.scale,
                    })
                }`,
            );
        }
    }
    if (geometry.imageRect) {
        assert(
            withinSheet(geometry.imageRect),
            "the real image stays within a paper's content area",
        );
    }
}

function assertSheetStack(
    sheets: SheetBox[],
    label: string,
    opts?: {
        expectedDims?: { width: number; height: number };
        scale?: number;
        strictX?: boolean;
    },
) {
    if (opts?.expectedDims && opts.scale !== undefined) {
        for (const sheet of sheets) {
            assert(
                Math.abs(sheet.width - opts.expectedDims.width * opts.scale) <
                        2 &&
                    Math.abs(
                            sheet.height -
                                opts.expectedDims.height * opts.scale,
                        ) < 2,
                `${label} preserves physical sheet dimensions at its scale`,
            );
        }
    }
    for (let i = 1; i < sheets.length; i++) {
        if (opts?.strictX) {
            assertEquals(
                sheets[i].x,
                sheets[0].x,
                "all paper stays on one horizontal axis",
            );
            assert(
                sheets[i].y >= sheets[i - 1].y + sheets[i - 1].height,
                "each following sheet is below the preceding sheet",
            );
        } else {
            assert(
                Math.abs(sheets[i].x - sheets[0].x) < 1 &&
                    sheets[i].y >= sheets[i - 1].y + sheets[i - 1].height,
                `${label} keeps all papers on one vertical axis`,
            );
        }
    }
}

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

function waitForParagraphInScrollView(
    page: Page,
    marker: string,
    fullyContained = false,
) {
    return page.waitForFunction(
        ({ needle, contained }) => {
            const area = document.querySelector(".document-editor-scroll-area")!
                .getBoundingClientRect();
            const p = [...document.querySelectorAll(".ProseMirror p")]
                .find((node) => node.textContent?.includes(needle))!
                .getBoundingClientRect();
            return contained
                ? p.top >= area.top && p.bottom <= area.bottom
                : p.bottom > area.top && p.top < area.bottom;
        },
        { needle: marker, contained: fullyContained },
    );
}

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

async function openMoreMenuItem(
    win: Locator,
    page: Page,
    action: "print" | "page-setup",
) {
    await win.locator('[data-notes-action="more"]').click();
    await page.locator(`[data-notes-action="${action}"]`).click();
}

async function openMatrixPage(
    harness: E2eHarness,
    authContext: BrowserContext,
    docId: string,
    viewport: { width: number; height: number },
) {
    const context = await harness.browser.newContext({
        viewport,
        reducedMotion: "reduce",
        storageState: { cookies: await authContext.cookies(), origins: [] },
    });
    const page = await context.newPage();
    await page.goto(harness.origin + "/");
    await openNoteRows(page);
    await page.locator(`[data-document-id="${docId}"] h4 button`).click();
    await page.locator(".ProseMirror").waitFor();
    await switchDocumentMode(page, "page");
    await stableLayout(page);
    await page.waitForFunction(() =>
        Number(
            document.querySelector(".pagination-viewport")?.getAttribute(
                "data-page-count",
            ),
        ) > 0
    );
    return {
        page,
        [Symbol.asyncDispose]: () => context.close(),
    };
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
        await Deno.writeFile(`${evidenceDir}/${fixture.name}.pdf`, pdf);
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

Deno.test("#147: production page layout, editing, paper settings and print flow", async () => {
    await using harness = await openE2eHarness();
    const { origin } = harness;
    const context = await harness.newContext({
        viewport: { width: 1440, height: 900 },
        reducedMotion: "reduce",
        permissions: ["clipboard-read", "clipboard-write"],
    });
    await context.addInitScript(() => {
        // Keep the real prepared print DOM available for PDF capture in headless Chromium.
        globalThis.print = () => {};
    });
    const page = await context.newPage();
    const evidenceDir = Deno.env.get("E2E_EVIDENCE_DIR")
        ? await createEvidenceDirectory("document-vertical-layout")
        : undefined;
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await registerUser(page, origin, {
        username: "vertical_consumer_147",
        displayName: "Vertical consumer",
        password: "Vertical-consumer-147!",
        theme: "light",
    });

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

    await page.reload();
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
    const pagePitch = await page.evaluate(() => {
        const sheets = document.querySelectorAll(".pagination-sheet");
        return sheets[1].getBoundingClientRect().top -
            sheets[0].getBoundingClientRect().top;
    });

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
    const thirdParagraph = paragraph("THIRDPAGEGLYPH147");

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
    await waitDoc((d) => d.body.includes("LAYOUTHISTORY147"));
    await page.keyboard.press("Shift+ArrowLeft");
    await stableLayout(page);
    const selectionBeforeSettings = await selectionSnapshot(page);
    assert(selectionBeforeSettings.text.length > 0);
    const settingsBaseline = await apiRequest<DocumentDto>(
        page,
        `/api/documents/${doc.id}`,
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
    for (const [size, orientation] of paperMatrix) {
        await setPaper(size, orientation);
        const expectedDims = physicalPaperDimensions(size, orientation);
        for (const viewport of responsiveViewports) {
            await using matrix = await openMatrixPage(
                harness,
                context,
                doc.id,
                viewport,
            );
            const geo = await measurePageMode(matrix.page, true);
            const typography = geo.typography!;
            const label = `${viewport.width}px ${size} ${orientation}`;
            assert(
                geo.documentWidth <= geo.viewportWidth + 1,
                `${label} keeps document width in the viewport`,
            );
            assertEquals(geo.pageCount, 3, `${label} keeps three pages`);
            assertEquals(geo.sheets.length, 3, `${label} keeps three sheets`);
            assert(
                geo.scale > 0 && geo.scale <= 1,
                `${label} uses a positive scale no greater than one`,
            );
            assertSheetStack(geo.sheets, label, {
                expectedDims,
                scale: geo.scale,
            });
            assertInsidePaper(
                await captureGlyphGeometry(
                    matrix.page,
                    THREE_PAGE_MARKERS,
                    true,
                ),
            );
            assertEquals(typography.fontToken, initialTypography.fontToken);
            assertEquals(typography.fontSize, initialTypography.fontSize);
            const expectedGlyphHeight = initialTypography.glyphHeight *
                geo.scale / initialGeo.scale;
            assert(
                Math.abs(typography.glyphHeight - expectedGlyphHeight) <= 1.25,
                `${label} changes glyph geometry only by page zoom`,
            );
            assertEquals(
                await matrix.page.locator(".ProseMirror").count(),
                1,
                `${label} uses one rich editor in its actual responsive Host`,
            );
        }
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
    await waitDoc((d) => !d.body.includes("LAYOUTHISTORY147"));
    // e2e-copy-ok: legacy UI control pending dedicated hook
    await win.getByRole("button", { name: "重做", exact: true }).click();
    await waitDoc((d) => d.body.includes("LAYOUTHISTORY147"));
    await assertSameEditorMounted(
        "history remains usable after every paper size and orientation",
    );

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
        await waitBreaks(1);
        await page.keyboard.press("Control+z");
        await waitBreaks(2);
        await page.keyboard.press("Control+y");
        await waitBreaks(1);
        await page.keyboard.press("Control+z");
        await waitBreaks(2);
    }

    await clickIntoEditor(firstParagraph);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("ENTERBLOCK147");
    await waitDoc((d) => d.body.includes("ENTERBLOCK147"));
    await page.keyboard.press("Control+z");
    await waitDoc((d) => !d.body.includes("ENTERBLOCK147"));
    await page.keyboard.press("Control+y");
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
    await waitDoc((d) => (d.body.match(/THIRDPAGEGLYPH147/g)?.length ?? 0) > 1);
    await page.keyboard.press("Control+z");
    await waitDoc((d) =>
        (d.body.match(/THIRDPAGEGLYPH147/g)?.length ?? 0) === 1
    );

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
    {
        await using mobile = await openMatrixPage(
            harness,
            context,
            doc.id,
            { width: 390, height: 844 },
        );
        const tallMobile = await measurePageMode(mobile.page);
        assert(
            tallMobile.documentWidth <= tallMobile.viewportWidth + 1,
            "the tall row does not create document-level horizontal overflow",
        );
        assertInsidePaper(
            await captureGlyphGeometry(
                mobile.page,
                tallMarkers,
                false,
                repeatedTallCell,
            ),
        );
    }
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
    assertEquals(pageErrors, [], "the production consumer page has no errors");
});

Deno.test("Documents continuous layout: scrolled long document keeps block handle active for lower blocks", async () => {
    await using harness = await openE2eHarness();
    const { origin } = harness;
    const { page } = await harness.newPage({
        viewport: { width: 1440, height: 900 },
    });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await registerUser(page, origin, {
        username: "continuous_handle_user",
        displayName: "Continuous handle user",
        password: "Continuous-handle-123!",
        theme: "light",
    });

    const longBody = Array.from(
        { length: 35 },
        (_, i) =>
            `LONG_BLOCK_${String(i + 1).padStart(2, "0")}: Continuous mode long document paragraph content for testing block handle hover after scrolling past one viewport height.`,
    ).join("\n\n");

    const doc = await apiRequest<DocumentDto>(
        page,
        "/api/documents",
        "POST",
        {
            title: "Long continuous block handle",
            body: longBody,
        },
    );

    await page.reload();
    await openNoteRows(page);
    await page.locator(`[data-document-id="${doc.id}"] h4 button`).click();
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
