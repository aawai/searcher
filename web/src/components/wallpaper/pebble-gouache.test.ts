import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import {
    applyPebbleGouache,
    GOUACHE_DISK_SECTORS,
    GOUACHE_DISK_SECTORS_BY_RADIUS,
    type PebbleGouacheRadius,
    type PebbleGouacheVariant,
} from "./pebble-gouache.ts";

function makeSolid(w: number, h: number, r: number, g: number, b: number) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
        const o = i * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 190;
    }
    return data;
}

function makeStepEdge(w: number, h: number, leftVal: number, rightVal: number) {
    const data = new Uint8ClampedArray(w * h * 4);
    const mid = Math.floor(w / 2);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const v = x < mid ? leftVal : rightVal;
            const o = (y * w + x) * 4;
            data[o] = v;
            data[o + 1] = v;
            data[o + 2] = v;
            data[o + 3] = 255;
        }
    }
    return data;
}

function avgBoxBlur(
    rgba: Uint8ClampedArray,
    w: number,
    h: number,
    radius: PebbleGouacheRadius,
) {
    const radiusSq = radius === 4 ? 18 : 5;
    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let sr = 0;
            let count = 0;
            for (let dy = -radius; dy <= radius; dy++) {
                for (let dx = -radius; dx <= radius; dx++) {
                    if (dx * dx + dy * dy > radiusSq) continue;
                    const sx = Math.max(0, Math.min(w - 1, x + dx));
                    const sy = Math.max(0, Math.min(h - 1, y + dy));
                    sr += rgba[(sy * w + sx) * 4];
                    count++;
                }
            }
            const v = Math.round(sr / count);
            const o = (y * w + x) * 4;
            out[o] = v;
            out[o + 1] = v;
            out[o + 2] = v;
            out[o + 3] = 255;
        }
    }
    return out;
}

function avgLuma(rgba: Uint8ClampedArray): number {
    let sum = 0;
    const count = rgba.length / 4;
    for (let i = 0; i < rgba.length; i += 4) {
        sum += (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
    }
    return sum / count;
}

test("GOUACHE_DISK_SECTORS cover 8 sectors with center pixel anchor for both r=2 and r=4", () => {
    for (const radius of [2, 4] as const) {
        const sectors = GOUACHE_DISK_SECTORS_BY_RADIUS[radius];
        assertEquals(sectors.length, 8);
        for (const sector of sectors) {
            assert(
                sector.length >= (radius === 4 ? 8 : 3),
                `r=${radius} sector too small: ${sector.length}`,
            );
            assertEquals(sector[0], { dx: 0, dy: 0 });
        }
    }
    assertEquals(GOUACHE_DISK_SECTORS, GOUACHE_DISK_SECTORS_BY_RADIUS[4]);
});

test("applyPebbleGouache outputs alpha=255 and uniform solid color without artifacts", () => {
    const out = applyPebbleGouache(makeSolid(16, 16, 120, 150, 190), 16, 16, "light");
    const r0 = out[0];
    const g0 = out[1];
    const b0 = out[2];
    for (let i = 0; i < out.length; i += 4) {
        assertEquals(out[i], r0);
        assertEquals(out[i + 1], g0);
        assertEquals(out[i + 2], b0);
        assertEquals(out[i + 3], 255);
    }
});

test("applyPebbleGouache preserves sharp step edge far better than equal-radius blur (r=2 and r=4)", () => {
    const w = 32;
    const h = 32;
    const mid = 16;
    const row = 16;
    const raw = makeStepEdge(w, h, 20, 235);
    for (const radius of [2, 4] as const) {
        const gouache = applyPebbleGouache(
            new Uint8ClampedArray(raw),
            w,
            h,
            "light",
            radius,
        );
        const blurred = avgBoxBlur(raw, w, h, radius);

        const gouacheJump =
            gouache[(row * w + mid) * 4] - gouache[(row * w + mid - 1) * 4];
        const blurJump =
            blurred[(row * w + mid) * 4] - blurred[(row * w + mid - 1) * 4];

        assert(
            gouacheJump >= 150,
            `r=${radius}: expected crisp edge jump >= 150, got ${gouacheJump}`,
        );
        assert(
            gouacheJump > blurJump * 2.5,
            `r=${radius}: expected gouache edge (${gouacheJump}) >> box blur edge (${blurJump})`,
        );
    }
});

test("applyPebbleGouache enforces clean blacks, dynamic range, and variant highlight order", () => {
    const variants: readonly PebbleGouacheVariant[] = [
        "darkHighkey",
        "dark",
        "light",
    ];
    const blackLumas: number[] = [];
    const whiteLumas: number[] = [];
    for (const variant of variants) {
        blackLumas.push(avgLuma(applyPebbleGouache(makeSolid(8, 8, 0, 0, 0), 8, 8, variant)));
        whiteLumas.push(
            avgLuma(applyPebbleGouache(makeSolid(8, 8, 255, 255, 255), 8, 8, variant)),
        );
    }
    for (let i = 0; i < variants.length; i++) {
        assert(
            blackLumas[i] <= 0.03,
            `${variants[i]} black floor too high/grey: ${blackLumas[i].toFixed(4)}`,
        );
    }
    assert(
        whiteLumas[0] >= 0.60,
        `darkHighkey white peak ${whiteLumas[0].toFixed(3)} < 0.60`,
    );
    assert(whiteLumas[0] < whiteLumas[1]);
    assert(whiteLumas[1] < whiteLumas[2]);
});
