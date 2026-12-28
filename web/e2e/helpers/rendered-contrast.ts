import { mkdir, writeFile } from "node:fs/promises";
import { assert, assertEquals } from "@std/assert";
import sharp from "sharp";
import type { Locator, Page } from "playwright";
import { settlePresentation, type RectBox } from "./browser.ts";

const linear = Array.from({ length: 256 }, (_, i) => {
    const v = i / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

async function sample(page: Page, clip: RectBox) {
    const png = await page.screenshot({ clip });
    const { data, info } = await sharp(png)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    const sx = info.width / clip.width;
    const sy = info.height / clip.height;
    function luminance(x: number, y: number) {
        const i = (Math.floor(y * sy) * info.width + Math.floor(x * sx)) * 3;
        return (
            0.2126 * linear[data[i]] +
            0.7152 * linear[data[i + 1]] +
            0.0722 * linear[data[i + 2]]
        );
    }
    return { png, luminance, sx, sy };
}

function ratio(a: number, b: number) {
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

async function fail(message: string, ...images: Buffer[]): Promise<never> {
    const dir = process.env.E2E_REPORT_DIR ?? "artifacts/e2e";
    await mkdir(dir, { recursive: true });
    const prefix = `${dir}/contrast-${crypto.randomUUID()}`;
    await Promise.all(
        images.map((image, i) => writeFile(`${prefix}-${i}.png`, image)),
    );
    throw new Error(`${message}; evidence: ${prefix}-*.png`);
}

/** Compare the painted stroke cores against the surrounding button surface. */
export async function checkWindowControls(frame: Locator, active: boolean) {
    const page = frame.page();
    await frame.and(page.locator(`[data-active="${active}"]`)).waitFor();
    await settlePresentation(page, frame);
    assertEquals(await frame.getAttribute("data-active"), String(active));
    const controls = frame.locator(".window-frame__actions button:visible");
    const boxes = await controls.evaluateAll((buttons) =>
        buttons.map((button) => {
            const svg = button.querySelector("svg")!;
            const b = svg.getBoundingClientRect();
            const x = b.x + b.width / 2;
            const y = b.y + b.height / 2;
            const root = document.documentElement.dataset;
            return {
                x,
                y,
                visible: button.contains(document.elementFromPoint(x, y)),
                label: [
                    root.visualStyle ?? "standard",
                    root.theme,
                    root.accent,
                    devicePixelRatio,
                    button.getAttribute("data-window-action") ?? "menu",
                ].join("/"),
            };
        }),
    );
    assertEquals(boxes.length, 4);
    const clip = {
        x: Math.floor(boxes[0].x) - 11,
        y: Math.floor(boxes[0].y) - 11,
        width: Math.ceil(boxes.at(-1)!.x - boxes[0].x) + 23,
        height: 23,
    };
    const { png, luminance, sx, sy } = await sample(page, clip);
    const results: number[] = [];
    for (const [i, box] of boxes.entries()) {
        assert(box.visible, `${box.label} obscured`);
        const cx = box.x - clip.x,
            cy = box.y - clip.y;
        const surface: number[] = [];
        for (let d = -5; d <= 5; d++) {
            for (const offset of [-9, 9])
                surface.push(
                    luminance(cx + d, cy + offset),
                    luminance(cx + offset, cy + d),
                );
        }
        const bg = surface.sort((a, b) => a - b)[surface.length >> 1];
        // SVG geometry identifies the strokes independently of their color. Exclude
        // antialiased edges, so washed-out or missing ink cannot select itself out.
        const cores = await controls.nth(i).evaluate(
            (button, { sx, sy, clip }) => {
                const svg = button.querySelector("svg")!;
                // Blink snaps the outer SVG viewport to device pixels before painting.
                const b = svg.getBoundingClientRect();
                const dx = b.x - Math.round(b.x * sx) / sx;
                const dy = b.y - Math.round(b.y * sy) / sy;
                const paths = [
                    ...svg.querySelectorAll<SVGGeometryElement>(
                        "path, line, rect, circle, polyline, polygon",
                    ),
                ].map((path) => ({
                    path,
                    inverse: path.getScreenCTM()!.inverse(),
                    fill: getComputedStyle(path).fill !== "none",
                    stroke: getComputedStyle(path).stroke !== "none",
                }));
                const inside = (x: number, y: number) =>
                    paths.some(({ path, inverse, fill, stroke }) => {
                        const p = new DOMPoint(
                            x + clip.x + dx,
                            y + clip.y + dy,
                        ).matrixTransform(inverse);
                        return (
                            (fill && path.isPointInFill(p)) ||
                            (stroke && path.isPointInStroke(p))
                        );
                    });
                const points: [number, number][] = [];
                for (
                    let j = Math.floor((b.top - clip.y) * sy);
                    j < (b.bottom - clip.y) * sy;
                    j++
                ) {
                    for (
                        let k = Math.floor((b.left - clip.x) * sx);
                        k < (b.right - clip.x) * sx;
                        k++
                    ) {
                        const x = (k + 0.5) / sx,
                            y = (j + 0.5) / sy;
                        if (
                            inside(x, y) &&
                            inside(x - 0.1 / sx, y) &&
                            inside(x + 0.1 / sx, y) &&
                            inside(x, y - 0.1 / sy) &&
                            inside(x, y + 0.1 / sy)
                        )
                            points.push([x, y]);
                    }
                }
                return points;
            },
            { sx, sy, clip },
        );
        const values = cores
            .map(([x, y]) => ratio(luminance(x, y), bg))
            .sort((a, b) => a - b);
        const contrast = values[Math.floor(values.length * 0.1)];
        if (values.length < 6 || !(contrast >= 3))
            await fail(
                `${box.label} active=${active}: ${values.length} stroke pixels, p10=${contrast}`,
                png,
            );
        results.push(contrast);
    }
    return Math.min(...results);
}

/** Check both pixels on every straight edge against the same selected surface. */
export async function checkSelectedFocus(page: Page, label: string) {
    const item = page.locator('.settings-nav-item[aria-current="page"]');
    await page.mouse.move(1, 1);
    await item.click();
    await page.mouse.move(1, 1);
    await page.keyboard.press("Tab");
    await settlePresentation(page, item);
    const box = await item.boundingBox();
    assert(box);
    const clip = {
        x: Math.floor(box.x) - 2,
        y: Math.floor(box.y) - 2,
        width: Math.ceil(box.width) + 5,
        height: Math.ceil(box.height) + 5,
    };
    const before = await sample(page, clip);
    await page.keyboard.press("Shift+Tab");
    await settlePresentation(page, item);
    assert(await item.evaluate((el) => el.matches(":focus-visible")), label);
    const focused = await sample(page, clip);
    const { inset, radius } = await item.evaluate((el) => {
        const style = getComputedStyle(el);
        return {
            inset: -parseFloat(style.outlineOffset),
            radius: parseFloat(style.borderTopLeftRadius),
        };
    });
    let weakest = Infinity;
    // The strip just inside the ring must remain the selected surface, not
    // invert along with it. Avoid the label and the selection bar.
    const inner = inset + 0.5;
    for (const vertical of [false, true]) {
        const size = vertical ? box.height : box.width;
        const cross = vertical ? box.width : box.height;
        const endCap = Math.min(
            Math.max(inset, Math.ceil(radius) + 1),
            Math.floor(box.height / 2),
            Math.floor(size / 2) - 2,
        );
        for (let d = endCap; d < size - endCap; d++) {
            for (const depth of [inset - 0.5, inset - 1.5]) {
                for (const v of [depth, cross - depth]) {
                    const x = box.x - clip.x + (vertical ? v : d);
                    const y = box.y - clip.y + (vertical ? d : v);
                    weakest = Math.min(
                        weakest,
                        ratio(before.luminance(x, y), focused.luminance(x, y)),
                        ratio(
                            focused.luminance(x, y),
                            focused.luminance(
                                vertical ? box.x - clip.x + (v === depth ? inner : cross - inner) : x,
                                vertical ? y : box.y - clip.y + (v === depth ? inner : cross - inner),
                            ),
                        ),
                    );
                }
            }
        }
    }
    for (const left of [true, false]) {
        for (const top of [true, false]) {
            const corner = Math.max(inset, Math.ceil(radius));
            let visible = false;
            for (let d = 0.5; d <= corner; d++) {
                const x = box.x - clip.x + (left ? d : box.width - d);
                const y = box.y - clip.y + (top ? d : box.height - d);
                if (ratio(before.luminance(x, y), focused.luminance(x, y)) >= 3) {
                    visible = true;
                    break;
                }
            }
            if (!visible) await fail(label + " missing focus corner", before.png, focused.png);
        }
    }
    const interiorX = box.x - clip.x + box.width - inset - 4;
    const interiorY = box.y - clip.y + box.height / 2;
    if (ratio(before.luminance(interiorX, interiorY), focused.luminance(interiorX, interiorY)) >= 3) {
        await fail(label + " selection inverted", before.png, focused.png);
    }
    if (!(weakest >= 3))
        await fail(
            `${label} focus contrast ${weakest}`,
            before.png,
            focused.png,
        );
    await page.keyboard.press("Tab");
    await settlePresentation(page, item);
    assertEquals(
        await item.evaluate((el) => el.matches(":focus-visible")),
        false,
    );
    assertEquals(await item.getAttribute("aria-current"), "page");
    return weakest;
}

/** Compare the same uninterrupted border/shadow strip before and after activation. */
export async function frameEdge(frame: Locator) {
    const box = await frame.boundingBox();
    assert(box);
    const { luminance } = await sample(frame.page(), {
        x: Math.round(box.x + box.width / 2) - 16,
        y: Math.round(box.y) - 6,
        width: 32,
        height: 10,
    });
    return Array.from({ length: 10 }, (_, y) => {
        let total = 0;
        for (let x = 0; x < 32; x++) total += luminance(x, y);
        return total / 32;
    });
}
