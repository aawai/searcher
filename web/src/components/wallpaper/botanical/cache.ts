import { drawAtmosphericStage } from "./atmosphere.ts";
import { createBounds, expandBounds } from "./physics.ts";
import { drawRockBase } from "./strokes.ts";
import type { BotanicalTexturePack } from "./textures.ts";
import type {
    BotanicalOrnament,
    BotanicalPalette,
    BotanicalScene,
} from "./types.ts";

export type OffscreenSurface = HTMLCanvasElement | OffscreenCanvas;

export interface OffscreenSurfaceBundle {
    readonly canvas: OffscreenSurface;
    readonly ctx: CanvasRenderingContext2D;
}

export type SurfaceFactory = (
    pixelWidth: number,
    pixelHeight: number,
) => OffscreenSurfaceBundle | null;

export interface TightSpriteCache {
    readonly canvas: OffscreenSurface;
    readonly minX: number;
    readonly minY: number;
    readonly logicalW: number;
    readonly logicalH: number;
}

export interface BotanicalRenderCache {
    scene: BotanicalScene | null;
    palette: BotanicalPalette | null;
    textures: BotanicalTexturePack | null;
    width: number;
    height: number;
    dpr: number;
    sceneSide: "left" | "right";
    atmosphereCanvas: OffscreenSurface | null;
    rocksCache: TightSpriteCache | null;
    branchScratch: OffscreenSurfaceBundle | null;
    branchScratchPixelW: number;
    branchScratchPixelH: number;
    readonly tintedWashTiles: Map<string, OffscreenSurface>;
    readonly ornaments: Map<BotanicalOrnament, TightSpriteCache>;
    readonly createSurface: SurfaceFactory;
}

function defaultCreateSurface(
    pixelWidth: number,
    pixelHeight: number,
): OffscreenSurfaceBundle | null {
    if (
        typeof document === "undefined" ||
        typeof document.createElement !== "function"
    ) {
        return null;
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(pixelWidth));
    canvas.height = Math.max(1, Math.ceil(pixelHeight));
    const ctx = canvas.getContext("2d");
    return ctx ? { canvas, ctx } : null;
}

function createTightSprite(
    cache: BotanicalRenderCache,
    rawMinX: number,
    rawMinY: number,
    rawMaxX: number,
    rawMaxY: number,
    draw: (ctx: CanvasRenderingContext2D) => void,
): TightSpriteCache | null {
    const minX = Math.floor(rawMinX);
    const minY = Math.floor(rawMinY);
    const logicalW = Math.max(2, Math.ceil(rawMaxX - minX));
    const logicalH = Math.max(2, Math.ceil(rawMaxY - minY));
    const surf = cache.createSurface(
        Math.ceil(logicalW * cache.dpr),
        Math.ceil(logicalH * cache.dpr),
    );
    if (!surf) return null;
    surf.ctx.setTransform(cache.dpr, 0, 0, cache.dpr, 0, 0);
    surf.ctx.translate(-minX, -minY);
    draw(surf.ctx);
    return { canvas: surf.canvas, minX, minY, logicalW, logicalH };
}

export function createBotanicalRenderCache(
    createSurface: SurfaceFactory = defaultCreateSurface,
): BotanicalRenderCache {
    return {
        scene: null,
        palette: null,
        textures: null,
        width: 0,
        height: 0,
        dpr: 1,
        sceneSide: "right",
        atmosphereCanvas: null,
        rocksCache: null,
        branchScratch: null,
        branchScratchPixelW: 0,
        branchScratchPixelH: 0,
        tintedWashTiles: new Map(),
        ornaments: new Map(),
        createSurface,
    };
}

export function invalidateBotanicalCache(cache: BotanicalRenderCache): void {
    cache.scene = null;
    cache.palette = null;
    cache.textures = null;
    cache.atmosphereCanvas = null;
    cache.rocksCache = null;
    cache.branchScratch = null;
    cache.branchScratchPixelW = 0;
    cache.branchScratchPixelH = 0;
    cache.tintedWashTiles.clear();
    cache.ornaments.clear();
}

export function acquireBranchScratch(
    cache: BotanicalRenderCache,
    pixelWidth: number,
    pixelHeight: number,
): OffscreenSurfaceBundle | null {
    const safeW = Math.max(2, Math.ceil(pixelWidth));
    const safeH = Math.max(2, Math.ceil(pixelHeight));
    if (
        cache.branchScratch &&
        cache.branchScratchPixelW >= safeW &&
        cache.branchScratchPixelH >= safeH
    ) {
        return cache.branchScratch;
    }
    const allocW = Math.max(cache.branchScratchPixelW, safeW);
    const allocH = Math.max(cache.branchScratchPixelH, safeH);
    const created = cache.createSurface(allocW, allocH);
    if (!created) return null;
    cache.branchScratch = created;
    cache.branchScratchPixelW = allocW;
    cache.branchScratchPixelH = allocH;
    return created;
}

export function syncBotanicalCache(
    cache: BotanicalRenderCache,
    scene: BotanicalScene,
    palette: BotanicalPalette,
    width: number,
    height: number,
    dpr: number,
    sceneSide: "left" | "right",
    textures: BotanicalTexturePack | null = null,
): void {
    const safeDpr = Math.max(0.5, Math.min(2, dpr));
    if (
        cache.scene !== scene ||
        cache.palette !== palette ||
        cache.textures !== textures ||
        cache.width !== width ||
        cache.height !== height ||
        Math.abs(cache.dpr - safeDpr) > 1e-4 ||
        cache.sceneSide !== sceneSide
    ) {
        invalidateBotanicalCache(cache);
        cache.scene = scene;
        cache.palette = palette;
        cache.textures = textures;
        cache.width = width;
        cache.height = height;
        cache.dpr = safeDpr;
        cache.sceneSide = sceneSide;
    }
}

function getTintedWashTile(
    cache: BotanicalRenderCache,
    washMask: CanvasImageSource,
    color: string,
): OffscreenSurface | null {
    const cached = cache.tintedWashTiles.get(color);
    if (cached) return cached;
    const tileSize = 256;
    const surf = cache.createSurface(tileSize, tileSize);
    if (
        !surf ||
        typeof surf.ctx.drawImage !== "function" ||
        typeof surf.ctx.fillRect !== "function"
    ) {
        return null;
    }
    surf.ctx.setTransform(1, 0, 0, 1, 0, 0);
    surf.ctx.clearRect(0, 0, tileSize, tileSize);
    surf.ctx.globalCompositeOperation = "source-over";
    surf.ctx.globalAlpha = 1;
    surf.ctx.drawImage(washMask, 0, 0, tileSize, tileSize);
    surf.ctx.globalCompositeOperation = "source-in";
    surf.ctx.fillStyle = color;
    surf.ctx.fillRect(0, 0, tileSize, tileSize);
    surf.ctx.globalCompositeOperation = "source-over";
    cache.tintedWashTiles.set(color, surf.canvas);
    return surf.canvas;
}

function applyPatternMask(
    ctx: CanvasRenderingContext2D,
    image: CanvasImageSource | null | undefined,
    x: number,
    y: number,
    width: number,
    height: number,
    alpha: number,
    offsetX = 0,
    offsetY = 0,
    patternScale = 1,
    compositeOp: GlobalCompositeOperation = "destination-out",
): void {
    if (
        !image || alpha <= 0 ||
        typeof ctx.createPattern !== "function" ||
        typeof ctx.fillRect !== "function"
    ) {
        return;
    }
    const pattern = ctx.createPattern(image, "repeat");
    if (!pattern) return;
    const safeScale = Math.max(0.1, patternScale);
    ctx.save();
    ctx.globalCompositeOperation = compositeOp;
    ctx.globalAlpha = alpha;
    if (safeScale !== 1) {
        ctx.scale(safeScale, safeScale);
    }
    const sx = x / safeScale;
    const sy = y / safeScale;
    const sw = width / safeScale;
    const sh = height / safeScale;
    const sox = offsetX / safeScale;
    const soy = offsetY / safeScale;
    if (sox !== 0 || soy !== 0) {
        ctx.translate(-sox, -soy);
    }
    ctx.fillStyle = pattern;
    ctx.fillRect(sx + sox, sy + soy, sw, sh);
    ctx.restore();
}

export function computeOrnamentLocalBounds(o: BotanicalOrnament): {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
} {
    switch (o.kind) {
        case "plumBlossom": {
            const pad = o.size * 1.25 + 8;
            return { minX: -pad, minY: -pad, maxX: pad, maxY: pad };
        }
        case "plumBud": {
            const r = o.size;
            return {
                minX: -(r * 0.7 + 8),
                minY: -(r * 1.15 + 8),
                maxX: r * 2.25 + 8,
                maxY: r * 1.15 + 8,
            };
        }
        case "ginkgo": {
            const s = o.size;
            return {
                minX: -10,
                minY: -(s * 1.18 + 10),
                maxX: o.stemLen + s * 1.28 + 10,
                maxY: s * 1.18 + 10,
            };
        }
        case "eucalyptus":
            return {
                minX: -12,
                minY: -(o.ry * 1.65 + 10),
                maxX: o.stemLen + o.rx * 1.95 + 10,
                maxY: o.ry * 1.45 + 10,
            };
        case "eucalyptusPod": {
            const pad = o.size * 2.4 + 10;
            return {
                minX: -10,
                minY: -pad,
                maxX: o.stemLen + pad,
                maxY: pad,
            };
        }
        case "mapleLeaf": {
            const r = o.size * 1.35 + 12;
            return {
                minX: Math.min(-12, o.stemLen - r),
                minY: -r,
                maxX: o.stemLen + r,
                maxY: r,
            };
        }
        case "fernPinna": {
            const maxY = (Math.abs(o.curve) + Math.abs(o.whip) + 0.12) * o.len +
                o.width * 1.9 + 10;
            return {
                minX: -(o.width + 10),
                minY: -maxY,
                maxX: o.len + o.width + 10,
                maxY,
            };
        }
        case "fernCrozier": {
            const pad = o.size * 2.3 + 12;
            return {
                minX: -pad,
                minY: -pad,
                maxX: pad,
                maxY: pad,
            };
        }
    }
}

export function drawCachedAtmosphere(
    cache: BotanicalRenderCache,
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    scale: number,
    palette: BotanicalPalette,
    rawProgress: number,
    embedded: boolean,
    sceneSide: "left" | "right",
): boolean {
    if (
        embedded || rawProgress < 0.999 || palette.overPhoto ||
        palette.solidSurface
    ) {
        return false;
    }
    if (!cache.atmosphereCanvas) {
        const maxEdge = Math.min(width, height) < 768 ? 1024 : 1920;
        const maxDim = Math.max(1, width, height);
        const atmoScale = Math.min(cache.dpr, 1, maxEdge / maxDim);
        const surf = cache.createSurface(
            Math.max(2, Math.ceil(width * atmoScale)),
            Math.max(2, Math.ceil(height * atmoScale)),
        );
        if (!surf) return false;
        surf.ctx.setTransform(atmoScale, 0, 0, atmoScale, 0, 0);
        drawAtmosphericStage(
            surf.ctx,
            width,
            height,
            scale,
            palette,
            1,
            false,
            sceneSide,
        );
        if (
            cache.textures?.washMask &&
            !palette.solidSurface &&
            palette.photoStyle !== "gongbi-line"
        ) {
            applyPatternMask(
                surf.ctx,
                cache.textures.washMask,
                0,
                0,
                width,
                height,
                palette.isDark ? 0.10 : 0.14,
                0,
                0,
                1,
                "destination-out",
            );
        }
        cache.atmosphereCanvas = surf.canvas;
    }
    ctx.drawImage(cache.atmosphereCanvas, 0, 0, width, height);
    return true;
}

export function drawCachedRocks(
    cache: BotanicalRenderCache,
    ctx: CanvasRenderingContext2D,
    scene: BotanicalScene,
    rawProgress: number,
    palette: BotanicalPalette,
): boolean {
    if (scene.rocks.length === 0 || rawProgress < 0.999) return false;
    if (!cache.rocksCache) {
        const b = createBounds();
        for (const rock of scene.rocks) {
            for (const pt of rock.points) expandBounds(b, pt.x, pt.y);
            for (const m of rock.mossDots) {
                expandBounds(b, m.x, m.y, Math.max(m.rx, m.ry));
            }
        }
        if (!Number.isFinite(b.minX)) return false;
        const pad = Math.ceil(28 * scene.scale);
        cache.rocksCache = createTightSprite(
            cache,
            b.minX - pad,
            b.minY - pad,
            b.maxX + pad,
            b.maxY + pad,
            (sctx) => {
                for (const rock of scene.rocks) {
                    drawRockBase(sctx, rock, 1, scene.scale, palette);
                }
                if (
                    cache.textures?.dryBrushMask &&
                    !palette.solidSurface &&
                    palette.photoStyle !== "gongbi-line"
                ) {
                    applyPatternMask(
                        sctx,
                        cache.textures.dryBrushMask,
                        b.minX - pad,
                        b.minY - pad,
                        b.maxX - b.minX + pad * 2,
                        b.maxY - b.minY + pad * 2,
                        palette.isDark ? 0.12 : 0.16,
                        0,
                        0,
                        1,
                        "destination-out",
                    );
                }
            },
        );
        if (!cache.rocksCache) return false;
    }
    const rc = cache.rocksCache;
    ctx.drawImage(rc.canvas, rc.minX, rc.minY, rc.logicalW, rc.logicalH);
    return true;
}

export function drawCachedOrnament(
    cache: BotanicalRenderCache,
    ctx: CanvasRenderingContext2D,
    scene: BotanicalScene,
    o: BotanicalOrnament,
    wx: number,
    wy: number,
    angle: number,
    op: number,
    palette: BotanicalPalette,
    layerA: number,
): boolean {
    if (op < 0.999) return false;
    let sprite = cache.ornaments.get(o);
    if (!sprite) {
        const b = computeOrnamentLocalBounds(o);
        const washMask = cache.textures?.washMask ?? null;
        const applyWash = washMask !== null &&
            !o.ghost &&
            !palette.solidSurface &&
            palette.photoStyle !== "gongbi-line";
        const isSmallOrn = o.kind === "plumBud" ||
            o.kind === "eucalyptusPod" ||
            o.kind === "fernCrozier";
        const afterWash = applyWash
            ? (wctx: CanvasRenderingContext2D) => {
                const ox = Math.round(((o.phase * 73) % 192 + 192) % 192);
                const oy = Math.round(((o.phase * 131) % 192 + 192) % 192);
                const patternScale = isSmallOrn ? 0.42 : 0.52;
                const poolAlpha = isSmallOrn
                    ? (palette.isDark ? 0.06 : 0.08)
                    : (palette.isDark ? 0.10 : 0.14);
                const liftAlpha = isSmallOrn
                    ? (palette.isDark ? 0.055 : 0.075)
                    : (palette.isDark ? 0.095 : 0.135);
                const minX = Math.floor(b.minX);
                const minY = Math.floor(b.minY);
                const rectW = Math.max(2, Math.ceil(b.maxX - minX));
                const rectH = Math.max(2, Math.ceil(b.maxY - minY));

                wctx.save();
                wctx.setTransform(cache.dpr, 0, 0, cache.dpr, 0, 0);
                wctx.translate(-minX, -minY);

                // Pass 1: ink pooling in Xuan-paper crevices (source-atop with tinted tile)
                const tintedTile = getTintedWashTile(
                    cache,
                    washMask,
                    palette.wash(o.tint, 1),
                );
                if (tintedTile) {
                    applyPatternMask(
                        wctx,
                        tintedTile,
                        minX,
                        minY,
                        rectW,
                        rectH,
                        poolAlpha,
                        ox,
                        oy,
                        patternScale,
                        "source-atop",
                    );
                }

                // Pass 2: raised-fiber paper lift (phase-shifted destination-out)
                applyPatternMask(
                    wctx,
                    washMask,
                    minX,
                    minY,
                    rectW,
                    rectH,
                    liftAlpha,
                    (ox + 97) % 192,
                    (oy + 61) % 192,
                    patternScale,
                    "destination-out",
                );

                wctx.restore();
            }
            : undefined;

        const created = createTightSprite(
            cache,
            b.minX,
            b.minY,
            b.maxX,
            b.maxY,
            (sctx) => {
                scene.module.drawOrnament(
                    sctx,
                    o,
                    0,
                    0,
                    0,
                    1,
                    palette,
                    layerA,
                    afterWash,
                );
            },
        );
        if (!created) return false;
        sprite = created;
        cache.ornaments.set(o, sprite);
    }
    ctx.save();
    ctx.translate(wx, wy);
    ctx.rotate(o.kind === "plumBlossom" ? angle * 0.2 : angle);
    ctx.drawImage(
        sprite.canvas,
        sprite.minX,
        sprite.minY,
        sprite.logicalW,
        sprite.logicalH,
    );
    ctx.restore();
    return true;
}

export interface BotanicalCachePoolEntry<TPalette = BotanicalPalette> {
    readonly key: string;
    readonly palette: TPalette;
    readonly cache: BotanicalRenderCache;
}

export interface BotanicalCachePool<TPalette = BotanicalPalette> {
    acquire: (
        paletteKey: string,
        geometryKey: string,
        buildPalette: () => TPalette,
    ) => BotanicalCachePoolEntry<TPalette>;
    size: () => number;
    clear: () => void;
}

/**
 * 2-slot LRU cache pool keeping both Light and Dark botanical offscreen sprite
 * sets warm simultaneously while sharing a single `branchScratch` surface.
 * Because each entry preserves its exact `palette` object identity alongside
 * its `cache`, `syncBotanicalCache` sees a reference hit and skips invalidation.
 */
export function createBotanicalCachePool<TPalette = BotanicalPalette>(
    createSurface: SurfaceFactory = defaultCreateSurface,
    maxSlots = 2,
): BotanicalCachePool<TPalette> {
    const safeMaxSlots = Math.max(1, Math.floor(maxSlots));
    const entries = new Map<string, BotanicalCachePoolEntry<TPalette>>();
    let currentGeometryKey = "";
    let activeEntry: BotanicalCachePoolEntry<TPalette> | null = null;
    let sharedScratch: OffscreenSurfaceBundle | null = null;
    let sharedScratchW = 0;
    let sharedScratchH = 0;

    const pullSharedScratch = () => {
        if (!activeEntry) return;
        const c = activeEntry.cache;
        if (
            c.branchScratch &&
            (c.branchScratch !== sharedScratch ||
                c.branchScratchPixelW > sharedScratchW ||
                c.branchScratchPixelH > sharedScratchH)
        ) {
            sharedScratch = c.branchScratch;
            sharedScratchW = c.branchScratchPixelW;
            sharedScratchH = c.branchScratchPixelH;
        }
    };

    const pushSharedScratch = (target: BotanicalRenderCache) => {
        target.branchScratch = sharedScratch;
        target.branchScratchPixelW = sharedScratchW;
        target.branchScratchPixelH = sharedScratchH;
    };

    const clear = () => {
        for (const entry of entries.values()) {
            invalidateBotanicalCache(entry.cache);
        }
        entries.clear();
        activeEntry = null;
        currentGeometryKey = "";
        sharedScratch = null;
        sharedScratchW = 0;
        sharedScratchH = 0;
    };

    return {
        acquire(paletteKey, geometryKey, buildPalette) {
            pullSharedScratch();
            if (currentGeometryKey !== geometryKey) {
                clear();
                currentGeometryKey = geometryKey;
            }
            const hit = entries.get(paletteKey);
            if (hit) {
                // Refresh LRU order
                entries.delete(paletteKey);
                entries.set(paletteKey, hit);
                pushSharedScratch(hit.cache);
                activeEntry = hit;
                return hit;
            }
            if (entries.size >= safeMaxSlots) {
                const oldestKey = entries.keys().next().value;
                if (oldestKey !== undefined) {
                    const evicted = entries.get(oldestKey);
                    if (evicted) {
                        // Detach shared scratch before invalidating evicted slot
                        evicted.cache.branchScratch = null;
                        evicted.cache.branchScratchPixelW = 0;
                        evicted.cache.branchScratchPixelH = 0;
                        invalidateBotanicalCache(evicted.cache);
                    }
                    entries.delete(oldestKey);
                }
            }
            const cache = createBotanicalRenderCache(createSurface);
            pushSharedScratch(cache);
            const entry: BotanicalCachePoolEntry<TPalette> = {
                key: paletteKey,
                palette: buildPalette(),
                cache,
            };
            entries.set(paletteKey, entry);
            activeEntry = entry;
            return entry;
        },
        size: () => entries.size,
        clear,
    };
}
