import { mkdir, writeFile } from "node:fs/promises";
import { assert, assertEquals } from "@std/assert";
import sharp from "sharp";
import type { CDPSession, Locator, Page } from "playwright";
import { settlePresentation, type RectBox } from "./browser.ts";

const linear = Array.from({ length: 256 }, (_, i) => {
    const v = i / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});

async function capture(page: Page, clip: RectBox, cdp?: CDPSession) {
    if (!cdp) return page.screenshot({ clip });
    // The matrix already waited for fonts and stable layout. Read the live
    // surface directly at native DPR, leaving zoomed/clipped cases to Playwright.
    const { cssVisualViewport: viewport } = await cdp.send("Page.getLayoutMetrics");
    if (viewport.scale !== 1 || clip.x < 0 || clip.y < 0 ||
        clip.x + clip.width > viewport.clientWidth ||
        clip.y + clip.height > viewport.clientHeight) {
        return page.screenshot({ clip });
    }
    const { data } = await cdp.send("Page.captureScreenshot", {
        format: "png",
        optimizeForSpeed: true,
        captureBeyondViewport: false,
        clip: {
            x: viewport.pageX + clip.x,
            y: viewport.pageY + clip.y,
            width: clip.width,
            height: clip.height,
            scale: 1,
        },
    });
    return Buffer.from(data, "base64");
}

async function sample(page: Page, clip: RectBox, cdp?: CDPSession) {
    return decode(await capture(page, clip, cdp), clip);
}

async function decode(png: Buffer, clip: RectBox) {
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

type StrokeMasks = [number, number][][];
const previousMasks = new WeakMap<Page, { key: string; masks: StrokeMasks }>();

/** Compare the painted stroke cores against the surrounding button surface. */
export async function checkWindowControls(
    frame: Locator,
    active: boolean,
    cdp?: CDPSession,
    interaction?: { index: number; state: ":focus-visible" | ":hover" | ":active" },
) {
    const page = frame.page();
    await frame.and(page.locator(`[data-active="${active}"]`)).waitFor();
    await settlePresentation(page, frame);
    const controls = frame.and(page.locator(`[data-active="${active}"]`))
        .locator(".window-frame__actions button:visible");
    const boxes = await controls.evaluateAll((buttons, expected) =>
        buttons.map((button, index) => {
            const svg = button.querySelector("svg")!;
            const b = svg.getBoundingClientRect();
            const x = b.x + b.width / 2;
            const y = b.y + b.height / 2;
            const root = document.documentElement.dataset;
            return {
                x,
                y,
                visible: button.contains(document.elementFromPoint(x, y)),
                matches: !expected || index !== expected.index || button.matches(expected.state),
                // Color changes need fresh pixels but do not change stroke masks.
                geometry: [
                    b.toJSON(),
                    svg.outerHTML,
                    ...Array.from(svg.querySelectorAll<SVGGeometryElement>(
                        "path, line, rect, circle, polyline, polygon",
                    ), (path) => {
                        const s = getComputedStyle(path);
                        return [
                            path.getScreenCTM()!.toString(),
                            ...["d", "x", "y", "width", "height", "rx", "ry", "cx", "cy", "r"]
                                .map((name) => s.getPropertyValue(name)),
                            s.fill !== "none", s.fillRule, s.stroke !== "none",
                            s.strokeWidth, s.strokeLinecap, s.strokeLinejoin,
                            s.strokeMiterlimit, s.strokeDasharray, s.strokeDashoffset,
                            s.vectorEffect,
                        ];
                    }),
                ],
                label: [
                    root.visualStyle ?? "standard",
                    root.theme,
                    root.accent,
                    devicePixelRatio,
                    button.getAttribute("data-window-action") ?? "menu",
                ].join("/"),
            };
        }), interaction ?? null,
    );
    assertEquals(boxes.length, 4, `Expected four controls with active=${active}`);
    if (interaction) {
        const box = boxes[interaction.index];
        assert(box.matches, `${box.label} expected ${interaction.state}`);
    }
    const clip = {
        x: Math.floor(boxes[0].x) - 11,
        y: Math.floor(boxes[0].y) - 11,
        width: Math.ceil(boxes.at(-1)!.x - boxes[0].x) + 23,
        height: 23,
    };
    const { png, luminance, sx, sy } = await sample(page, clip, cdp);
    const key = JSON.stringify([sx, sy, clip, boxes.map((box) => box.geometry)]);
    const previous = previousMasks.get(page);
    const masks = previous?.key === key ? previous.masks : await controls.evaluateAll(
        (buttons, { sx, sy, clip }) =>
            buttons.map((button) => {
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
            }),
        { sx, sy, clip },
    );
    assertEquals(masks.length, boxes.length);
    if (previous?.key !== key) previousMasks.set(page, { key, masks });
    let minimum = Infinity;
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
        const values = masks[i]
            .map(([x, y]) => ratio(luminance(x, y), bg))
            .sort((a, b) => a - b);
        const contrast = values[Math.floor(values.length * 0.1)];
        if (values.length < 6 || !(contrast >= 3))
            await fail(
                `${box.label} active=${active}: ${values.length} stroke pixels, p10=${contrast}`,
                png,
            );
        minimum = Math.min(minimum, contrast);
    }
    return minimum;
}

/** Find a continuous two-pixel change on every edge, independent of the caret and text. */
export async function checkSearchFocus(
    input: Locator,
    baseline?: {
        box: RectBox;
        image: { png: Buffer; luminance(x: number, y: number): number };
    },
) {
    const page = input.page();
    // Capture before moving focus: refocusing would conceal a lost outline after Escape.
    assert(await input.evaluate((el) => el === document.activeElement));
    const value = await input.inputValue();
    await settlePresentation(page, input);
    const box = await input.boundingBox();
    assert(box);
    const clip = {
        x: Math.floor(box.x) - 6,
        y: Math.floor(box.y) - 6,
        width: Math.ceil(box.width) + 13,
        height: Math.ceil(box.height) + 13,
    };
    const focused = await sample(page, clip);
    // Reuse the idle reference while navigating: blurring would dismiss the list.
    if (!baseline) {
        await page.keyboard.press("Shift+Tab");
        await settlePresentation(page, input);
        assert(await input.evaluate((el) => el !== document.activeElement));
        assertEquals(await input.inputValue(), value);
        assertEquals(await input.boundingBox(), box);
        baseline = { box, image: await sample(page, clip) };
    }
    assertEquals(box, baseline.box);
    const unfocused = baseline.image;
    for (const vertical of [false, true]) {
        const length = vertical ? box.height : box.width;
        const cross = vertical ? box.width : box.height;
        for (const side of [1, -1]) {
            const edge = (vertical ? box.x - clip.x : box.y - clip.y) + (side === 1 ? 0 : cross);
            const line = (image: typeof unfocused, d: number, depth: number) => {
                const pos = edge + side * depth;
                return vertical
                    ? image.luminance(pos, box.y - clip.y + d)
                    : image.luminance(box.x - clip.x + d, pos);
            };
            let found = false;
            for (let start = -4.5; start <= 4.5 && !found; start++) {
                found = true;
                for (let d = 9; d < length - 9 && found; d++) {
                    const paper = line(focused, d, start - 1);
                    for (const depth of [start, start + 1]) {
                        const ink = line(focused, d, depth);
                        if (ratio(ink, paper) < 3 || ratio(ink, line(unfocused, d, depth)) < 3) {
                            found = false;
                            break;
                        }
                    }
                }
            }
            if (!found) await fail(
                `Missing 2px input focus: vertical=${vertical}, side=${side}`,
                unfocused.png, focused.png,
            );
        }
    }
    return baseline;
}

// Integrate the 2px stroke along each normal: individual edge pixels include the surround.
function capContrast(
    luminance: (x: number, y: number) => number,
    cx: number, cy: number, radius: number, side: number, inside: number,
) {
    let minimum = Infinity;
    for (let angle = -90; angle <= 90; angle += 0.25) {
        const radians = angle * Math.PI / 180;
        const dx = side * Math.cos(radians);
        const dy = Math.sin(radians);
        const at = (inset: number) => luminance(
            cx + dx * (radius - inset), cy + dy * (radius - inset),
        );
        let ink = 0;
        for (let i = 0; i < 32; i++) ink += at((i + 0.5) / 16);
        minimum = Math.min(minimum, ratio(ink / 32, at(inside)), ratio(ink / 32, at(-1.5)));
    }
    return minimum;
}

/** Compare the same Dock key before and after keyboard focus, including the active app. */
export async function checkDockFocus(item: Locator, key: "Tab" | "Shift+Tab") {
    const page = item.page();
    await settlePresentation(page, item);
    assert(await item.evaluate((el) => !el.matches(":focus")));
    const box = await item.boundingBox();
    assert(box);
    // The 2px ring straddles the edge of the button by 1px on each side.
    const radius = box.height / 2 + 1;
    const center = radius + 2;
    const clip = {
        x: box.x + box.width / 2 - center,
        y: box.y + box.height / 2 - center,
        width: 2 * center,
        height: 2 * center,
    };
    const before = await sample(page, clip);
    await page.keyboard.press(key);
    await settlePresentation(page, item);
    assert(await item.evaluate((el) => el.matches(":focus-visible")));
    assertEquals(await item.boundingBox(), box);
    const { png, luminance } = await sample(page, clip);
    for (const side of [-1, 1]) {
        // The inner pixel can already be dark on an active key. Compare the outer
        // pixel against its unfocused position at all four axis-aligned edges.
        const edge = center + side * (radius - 0.5);
        const minimum = Math.min(
            capContrast(luminance, center, center, radius, side, 3),
            ratio(luminance(edge, center), before.luminance(edge, center)),
            ratio(luminance(center, edge), before.luminance(center, edge)),
        );
        if (!(minimum >= 3)) await fail(
            `Dock focus (${key}, side=${side}): ${minimum}:1`, before.png, png,
        );
    }
}

/** Sample across the 2px focus stroke, following the capsule rather than its bounding box. */
export async function checkSearchTrayFocus(tray: Locator) {
    const page = tray.page();
    await settlePresentation(page, tray);
    const box = await tray.boundingBox();
    assert(box);
    const pad = 2;
    const { png, luminance } = await sample(page, {
        x: box.x - pad,
        y: box.y - pad,
        width: box.width + pad * 2,
        height: box.height + pad * 2,
    });
    const radius = box.height / 2;
    let minimum = Infinity;
    for (const side of [-1, 1]) {
        const cx = side < 0 ? radius : box.width - radius;
        // A strong inner pixel can hide a faded outer pixel in the radial average.
        // Check the two columns separately where both pixel centres fall inside the cap.
        for (let y = 0.5; y < box.height; y++) {
            if (Math.hypot(radius - 0.5, y - radius) > radius) continue;
            const at = (d: number) => luminance(pad + cx + side * (radius - d), pad + y);
            const inside = at(3.5);
            const outside = at(-1.5);
            for (const ink of [at(0.5), at(1.5)]) {
                minimum = Math.min(minimum, ratio(ink, inside), ratio(ink, outside));
            }
        }
        minimum = Math.min(minimum, capContrast(
            luminance, pad + cx, pad + radius, radius, side, 4.5,
        ));
    }
    if (!(minimum >= 3)) await fail(`Search tray focus: ${minimum}:1`, png);
}

/** Check both pixels on every straight edge against the same selected surface. */
export async function checkSelectedFocus(page: Page, label: string, cdp: CDPSession) {
    const item = page.locator('.settings-nav-item[aria-current="page"]');
    // The selected link is already current: establish the tab origin without
    // re-navigating the settings route after each accent change.
    await page.mouse.move(1, 1);
    await item.focus();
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
    const baseline = await capture(page, clip, cdp);
    await page.keyboard.press("Shift+Tab");
    await settlePresentation(page, item);
    const { visible, inset, radius } = await item.evaluate((el) => {
        const style = getComputedStyle(el);
        return {
            visible: el.matches(":focus-visible"),
            inset: -parseFloat(style.outlineOffset),
            radius: parseFloat(style.borderTopLeftRadius),
        };
    });
    assert(visible, label);
    const [before, focused] = await Promise.all([
        decode(baseline, clip),
        sample(page, clip, cdp),
    ]);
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
        await item.evaluate((el) => ({
            visible: el.matches(":focus-visible"),
            current: el.getAttribute("aria-current"),
        })),
        { visible: false, current: "page" },
    );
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
