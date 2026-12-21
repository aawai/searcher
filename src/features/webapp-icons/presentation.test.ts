import { assertEquals } from "@std/assert";
import sharp from "sharp";
import { normalizeIcon } from "./presentation.ts";

function assertColorNear(
    actual: number[],
    expected: readonly [number, number, number],
    tolerance = 10,
) {
    for (let i = 0; i < 3; i++) {
        assertEquals(
            Math.abs(actual[i] - expected[i]) <= tolerance,
            true,
            `Channel ${i}: expected ~${expected[i]}, got ${actual[i]}`,
        );
    }
}

Deno.test("icon presentation v3: solid full-bleed square stays fullbleed with opaque corners", async () => {
    const rgba = new Uint8Array(64 * 64 * 4);
    for (let i = 0; i < 64 * 64; i++) {
        rgba.set([220, 30, 40, 255], i * 4);
    }
    const bytes = await sharp(rgba, {
        raw: { width: 64, height: 64, channels: 4 },
    }).png().toBuffer();

    const { bytes: out, meta } = await normalizeIcon(bytes, "image/png");
    assertEquals(meta.mode, "fullbleed");
    assertEquals(meta.lowRes, undefined);

    const sharpMeta = await sharp(out).metadata();
    assertEquals(sharpMeta.format, "webp");
    assertEquals(sharpMeta.width, 160);
    assertEquals(sharpMeta.height, 160);

    const { data, info } = await sharp(out).ensureAlpha().raw().toBuffer({
        resolveWithObject: true,
    });
    assertEquals(info.width, 160);
    assertColorNear([...data.subarray(0, 3)], [220, 30, 40]);
    assertEquals(data[3] >= 250, true);
});

Deno.test("icon presentation v3: rounded-corner solid card becomes fullbleed with no white box", async () => {
    const size = 128;
    const radius = 24;
    const rgba = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const dx = Math.max(radius - x, 0, x - (size - 1 - radius));
            const dy = Math.max(radius - y, 0, y - (size - 1 - radius));
            const inside = dx * dx + dy * dy <= radius * radius;
            rgba.set(
                inside ? [230, 95, 25, 255] : [0, 0, 0, 0],
                (y * size + x) * 4,
            );
        }
    }
    const bytes = await sharp(rgba, {
        raw: { width: size, height: size, channels: 4 },
    }).png().toBuffer();

    const { bytes: out, meta } = await normalizeIcon(bytes, "image/png");
    assertEquals(meta.mode, "fullbleed");

    const { data } = await sharp(out).ensureAlpha().raw().toBuffer({
        resolveWithObject: true,
    });
    // Rounded corners were inset-cropped out: top-left corner should now be card color, not white.
    assertColorNear([...data.subarray(0, 3)], [230, 95, 25]);
    assertEquals(data[3] >= 250, true);
});

Deno.test("icon presentation v3: legacy v2 white-framed rounded card self-heals to fullbleed", async () => {
    const canvas = 160;
    const inner = 96;
    const offset = 32;
    const radius = 16;
    const rgba = new Uint8Array(canvas * canvas * 4);
    for (let y = 0; y < canvas; y++) {
        for (let x = 0; x < canvas; x++) {
            const ix = x - offset;
            const iy = y - offset;
            let inCard = false;
            if (ix >= 0 && ix < inner && iy >= 0 && iy < inner) {
                const dx = Math.max(radius - ix, 0, ix - (inner - 1 - radius));
                const dy = Math.max(radius - iy, 0, iy - (inner - 1 - radius));
                inCard = dx * dx + dy * dy <= radius * radius;
            }
            rgba.set(
                inCard ? [18, 22, 30, 255] : [255, 255, 255, 255],
                (y * canvas + x) * 4,
            );
        }
    }
    const bytes = await sharp(rgba, {
        raw: { width: canvas, height: canvas, channels: 4 },
    }).png().toBuffer();

    const { bytes: out, meta } = await normalizeIcon(bytes, "image/png");
    assertEquals(meta.mode, "fullbleed");

    const { data } = await sharp(out).ensureAlpha().raw().toBuffer({
        resolveWithObject: true,
    });
    // Edge pixel (0, 80) and corner (0, 0) are now dark card color instead of v2 white frame.
    assertColorNear([...data.subarray(0, 3)], [18, 22, 30]);
    const edgeIdx = (80 * 160 + 2) * 4;
    assertColorNear([...data.subarray(edgeIdx, edgeIdx + 3)], [18, 22, 30]);
});

Deno.test("icon presentation v3: preserves alpha for glyphs and applies optical scaling", async () => {
    const size = 128;
    // 1. Heavy solid circle
    const circle = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const dx = x - 63.5;
            const dy = y - 63.5;
            const inside = dx * dx + dy * dy <= 60 * 60;
            circle.set(
                inside ? [20, 20, 24, 255] : [0, 0, 0, 0],
                (y * size + x) * 4,
            );
        }
    }
    const circleBytes = await sharp(circle, {
        raw: { width: size, height: size, channels: 4 },
    }).png().toBuffer();
    const circleOut = await normalizeIcon(circleBytes, "image/png");
    assertEquals(circleOut.meta.mode, "glyph");
    assertEquals(circleOut.meta.isDarkMonochrome, true);

    // 2. Thin cross (low fill ratio)
    const cross = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const inArm = Math.abs(x - 63.5) < 8 || Math.abs(y - 63.5) < 8;
            cross.set(
                inArm ? [40, 120, 235, 255] : [0, 0, 0, 0],
                (y * size + x) * 4,
            );
        }
    }
    const crossBytes = await sharp(cross, {
        raw: { width: size, height: size, channels: 4 },
    }).png().toBuffer();
    const crossOut = await normalizeIcon(crossBytes, "image/png");
    assertEquals(crossOut.meta.mode, "glyph");
    assertEquals(crossOut.meta.isDarkMonochrome, undefined);
    assertEquals(typeof crossOut.meta.dominantHue, "number");

    // Verify alpha corner is transparent and thin mark bounding box is larger than solid circle
    const measureSpan = async (buf: Uint8Array) => {
        const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({
            resolveWithObject: true,
        });
        assertEquals(data[3], 0, "glyph corner must stay transparent");
        let minX = info.width;
        let maxX = -1;
        for (let y = 0; y < info.height; y++) {
            for (let x = 0; x < info.width; x++) {
                if (data[(y * info.width + x) * 4 + 3] > 64) {
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                }
            }
        }
        return maxX - minX + 1;
    };

    const circleSpan = await measureSpan(circleOut.bytes);
    const crossSpan = await measureSpan(crossOut.bytes);
    assertEquals(
        crossSpan > circleSpan,
        true,
        `expected thin cross span (${crossSpan}) > heavy circle span (${circleSpan})`,
    );
});

Deno.test("icon presentation v3: BFS white strip keeps enclosed interior white intact", async () => {
    const size = 120;
    const rgba = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const dx = x - 59.5;
            const dy = y - 59.5;
            const dist = Math.hypot(dx, dy);
            // White outer background -> black ring (r 25..42) -> enclosed white core (r < 25)
            const isRing = dist >= 25 && dist <= 42;
            rgba.set(
                isRing ? [15, 15, 18, 255] : [255, 255, 255, 255],
                (y * size + x) * 4,
            );
        }
    }
    const bytes = await sharp(rgba, {
        raw: { width: size, height: size, channels: 4 },
    }).png().toBuffer();

    const { bytes: out, meta } = await normalizeIcon(bytes, "image/png");
    assertEquals(meta.mode, "glyph");

    const { data } = await sharp(out).ensureAlpha().raw().toBuffer({
        resolveWithObject: true,
    });
    // Outer corner transparent, center white core remains opaque white.
    assertEquals(data[3], 0);
    const center = (80 * 160 + 80) * 4;
    assertEquals(data[center + 3] >= 250, true);
    assertColorNear([...data.subarray(center, center + 3)], [255, 255, 255]);
});

Deno.test("icon presentation v3: warm beige full-bleed square is not misclassified as white matte", async () => {
    const size = 96;
    const rgba = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const isMark = Math.hypot(x - 47.5, y - 47.5) < 22;
            rgba.set(
                isMark ? [40, 42, 48, 255] : [234, 227, 210, 255],
                (y * size + x) * 4,
            );
        }
    }
    const bytes = await sharp(rgba, {
        raw: { width: size, height: size, channels: 4 },
    }).png().toBuffer();

    const { bytes: out, meta } = await normalizeIcon(bytes, "image/png");
    assertEquals(meta.mode, "fullbleed");
    const { data } = await sharp(out).ensureAlpha().raw().toBuffer({
        resolveWithObject: true,
    });
    assertColorNear([...data.subarray(0, 3)], [234, 227, 210]);
});

Deno.test("icon presentation v3: marks small raster as lowRes while SVG stays crisp", async () => {
    const smallPng = await sharp({
        create: {
            width: 16,
            height: 16,
            channels: 4,
            background: { r: 80, g: 40, b: 220, alpha: 1 },
        },
    }).png().toBuffer();
    const smallOut = await normalizeIcon(smallPng, "image/png");
    assertEquals(smallOut.meta.lowRes, true);

    const svgBytes = new TextEncoder().encode(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="6" fill="#2563eb"/></svg>`,
    );
    const svgOut = await normalizeIcon(svgBytes, "image/svg+xml");
    assertEquals(svgOut.meta.lowRes, undefined);
});

Deno.test("icon presentation v3: forceFullBleed fills canvas even with alpha corners", async () => {
    const rounded = new Uint8Array(32 * 32 * 4);
    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
            const isCorner = (x === 0 || x === 31) && (y === 0 || y === 31);
            rounded.set([10, 80, 200, isCorner ? 0 : 255], (y * 32 + x) * 4);
        }
    }
    const roundedBytes = await sharp(rounded, {
        raw: { width: 32, height: 32, channels: 4 },
    }).png().toBuffer();
    const { bytes: forcedOut, meta } = await normalizeIcon(
        roundedBytes,
        "image/png",
        { forceFullBleed: true },
    );
    assertEquals(meta.mode, "fullbleed");
    const forcedRaw = await sharp(forcedOut).removeAlpha().raw().toBuffer({
        resolveWithObject: true,
    });
    const topEdge = (2 * 160 + 80) * 3;
    assertColorNear(
        [...forcedRaw.data.subarray(topEdge, topEdge + 3)],
        [10, 80, 200],
    );
});
