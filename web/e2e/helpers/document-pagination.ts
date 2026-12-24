import { assert, assertEquals } from "@std/assert";
import type { Locator, Page } from "playwright";

export type PaperSize = "a4" | "letter";
export type Orientation = "portrait" | "landscape";

export interface ElementRect {
    x: number;
    y: number;
    right: number;
    bottom: number;
}

export interface SheetBox {
    x: number;
    y: number;
    width: number;
    height: number;
}

export const THREE_PAGE_MARKERS = [
    "FIRSTPAGEGLYPH147",
    "SECONDPAGEGLYPH147",
    "THIRDPAGEGLYPH147",
];

export function physicalPaperDimensions(
    size: PaperSize,
    orientation: Orientation,
) {
    const portrait = size === "a4"
        ? { width: 210 * 96 / 25.4, height: 297 * 96 / 25.4 }
        : { width: 215.9 * 96 / 25.4, height: 279.4 * 96 / 25.4 };
    return orientation === "portrait"
        ? portrait
        : { width: portrait.height, height: portrait.width };
}

export async function stableLayout(page: Page): Promise<void> {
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

export function measurePageMode(page: Page, includeTypography = false) {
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

export function captureGlyphGeometry(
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

export function assertInsidePaper(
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

export function assertSheetStack(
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

export function waitForParagraphInScrollView(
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

export async function openMoreMenuItem(
    win: Locator,
    page: Page,
    action: "print" | "page-setup",
) {
    await win.locator('[data-notes-action="more"]').click();
    await page.locator(`[data-notes-action="${action}"]`).click();
}

/** Triggers the editor container's immediate `session.save("manual")` shortcut without losing focus or selection. */
export async function flushEditorSave(page: Page): Promise<void> {
    await page.keyboard.press("Control+s");
}

/** Waits until viewport resize, responsive window frame, pagination mode/count, and first sheet dimensions converge. */
export async function waitForViewportAndPaper(
    page: Page,
    viewportWidth: number,
    expectedDims: { width: number; height: number },
    expectedPages?: number,
): Promise<void> {
    await page.waitForFunction(
        ({ vw, dims, pages }) => {
            if (globalThis.innerWidth !== vw) return false;
            const frame = document.querySelector<HTMLElement>(
                '[data-window-id="notes"]',
            );
            if (frame) {
                const fr = frame.getBoundingClientRect();
                if (!(fr.width > 0 && fr.right <= vw + 1)) return false;
            }
            const vp = document.querySelector<HTMLElement>(
                ".pagination-viewport",
            );
            if (!vp || vp.dataset.paginationMode !== "page") return false;
            const count = Number(vp.dataset.pageCount ?? "0");
            if (pages !== undefined ? count !== pages : count <= 0) {
                return false;
            }
            const firstSheet = document.querySelector<HTMLElement>(
                ".pagination-sheet",
            );
            if (!firstSheet) return false;
            const rect = firstSheet.getBoundingClientRect();
            const rawZoom = Number.parseFloat(getComputedStyle(vp).zoom);
            const scale = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
            return Math.abs(rect.width - dims.width * scale) < 2 &&
                Math.abs(rect.height - dims.height * scale) < 2;
        },
        { vw: viewportWidth, dims: expectedDims, pages: expectedPages },
    );
}
