import { assert, assertEquals } from "@std/assert";
import sharp from "sharp";
import { srgbToOklch } from "../../design-system/wallpaper-accent.ts";
import {
    BOTANICAL_ARCHETYPE_NAMES,
    BOTANICAL_MAX_CANVAS_PIXELS,
    type BotanicalArchetype,
    type BotanicalPalette,
    type BotanicalRuntimeState,
    type BotanicalScene,
    type BotanicalSpeciesModule,
    type BotanicalTexturePack,
    buildBotanicalPalette,
    type ConcreteBotanicalSpecies,
    createBotanicalCachePool,
    createBotanicalRenderCache,
    createBotanicalRuntimeState,
    evalBranchBendBasis,
    evalBranchNominalHalfWidth,
    evalBranchRenderedHalfWidth,
    evalGustEnvelope,
    evalLightShaftWeight,
    evalParentJunctionHalfWidth,
    evalSafeBranchEmbed,
    evalVisitorRoamProgress,
    generateBotanicalScene,
    getVisitorReturnShowSec,
    isBotanicalAmbientEnabled,
    isBotanicalSceneActive,
    isCompactBotanicalViewport,
    loadBotanicalSpecies,
    nextBotanicalWakeDelayMs,
    renderBotanicalFrame,
    resolveBotanicalArchetype,
    resolveBotanicalBackdropAdaptation,
    resolveBotanicalCanvasDpr,
    resolveBotanicalSpecies,
    resolveBotanicalViewport,
    resolveBranchSpringParams,
    resolveDiurnalWindScale,
    resolveSolarTerm,
    resolveVisitorRoamDuration,
    sampleWoodyBranch,
    stepBotanicalWindSpring,
    type SurfaceFactory,
    triggerBotanicalGust,
    triggerBotanicalResonance,
    triggerBotanicalTap,
} from "./botanical/index.ts";

type RenderArgs = Parameters<typeof renderBotanicalFrame>[0];
type DrifterList = RenderArgs["drifters"];

const SPECIES: readonly ConcreteBotanicalSpecies[] = [
    "ginkgo",
    "maple",
    "eucalyptus",
    "plum",
    "fern",
];
const RGBA_RE = /^rgba\(\d+,\d+,\d+,\d+\.\d+\)$/;
const IDLE_POINTER: RenderArgs["pointer"] = {
    x: -9999,
    y: -9999,
    vx: 0,
    vy: 0,
    lastT: 0,
    lastRustleSpawn: 0,
};

const MODULES: Record<ConcreteBotanicalSpecies, BotanicalSpeciesModule> = Object
    .fromEntries(
        await Promise.all(
            SPECIES.map(async (sp) =>
                [sp, await loadBotanicalSpecies(sp)] as const
            ),
        ),
    ) as Record<ConcreteBotanicalSpecies, BotanicalSpeciesModule>;

function desktopScene(
    species: ConcreteBotanicalSpecies,
    dateKey: string,
    opts?: Parameters<typeof generateBotanicalScene>[6],
    dockInsets?: Parameters<typeof generateBotanicalScene>[5],
): BotanicalScene {
    return generateBotanicalScene(
        MODULES[species],
        1440,
        900,
        dateKey,
        false,
        dockInsets,
        opts,
    );
}

function parseRgb(s: string): readonly [number, number, number] {
    const m = s.match(/^rgba\((\d+),(\d+),(\d+),/);
    assert(m, `Expected rgba string: ${s}`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function alphaOf(s: string): number {
    return Number(s.match(/,([^,)]+)\)$/)?.[1] ?? "0");
}

function rosePalette(
    isDark: boolean,
    overPhoto = false,
    hour?: number,
    species?: ConcreteBotanicalSpecies,
    options?: Parameters<typeof buildBotanicalPalette>[6],
): BotanicalPalette {
    return buildBotanicalPalette(
        isDark,
        "#be123c",
        isDark ? "#f5f5f7" : "#1d1d1f",
        overPhoto,
        hour,
        species,
        options,
    );
}

function createMockCanvasContext() {
    const coords: number[] = [];
    const checkNums = (...nums: number[]) => {
        for (const n of nums) coords.push(n);
    };
    const mockGradient = {
        addColorStop: (_offset: number, _color: string) => {},
    } as unknown as CanvasGradient;
    const noop = () => {};
    const scaleStack: Array<[number, number]> = [[1, 1]];
    let gco = "source-over";

    const stats = {
        fill: 0,
        stroke: 0,
        fillText: 0,
        ellipse: 0,
        drawImage: 0,
        nonEmptyDash: 0,
        curves: 0,
        arcs: [] as Array<{ r: number; scaleX: number; scaleY: number }>,
        translates: [] as Array<readonly [number, number]>,
        compositeOps: [] as string[],
    };

    const raw = {
        fillStyle: "",
        strokeStyle: "",
        font: "",
        textAlign: "center",
        textBaseline: "middle",
        lineWidth: 1,
        lineCap: "butt",
        lineJoin: "miter",
        get globalCompositeOperation() {
            return gco;
        },
        set globalCompositeOperation(v: string) {
            gco = v;
            stats.compositeOps.push(v);
        },
        save: () => {
            const top = scaleStack[scaleStack.length - 1];
            scaleStack.push([top[0], top[1]]);
        },
        restore: () => {
            if (scaleStack.length > 1) scaleStack.pop();
        },
        translate: (x: number, y: number) => {
            stats.translates.push([x, y]);
            checkNums(x, y);
        },
        rotate: (a: number) => checkNums(a),
        scale: (x: number, y: number) => {
            const top = scaleStack[scaleStack.length - 1];
            top[0] *= x;
            top[1] *= y;
            checkNums(x, y);
        },
        clearRect: (x: number, y: number, w: number, h: number) =>
            checkNums(x, y, w, h),
        beginPath: noop,
        closePath: noop,
        moveTo: (x: number, y: number) => checkNums(x, y),
        lineTo: (x: number, y: number) => checkNums(x, y),
        quadraticCurveTo: (...n: [number, number, number, number]) => {
            stats.curves++;
            checkNums(...n);
        },
        bezierCurveTo: (
            ...n: [number, number, number, number, number, number]
        ) => {
            stats.curves++;
            checkNums(...n);
        },
        arc: (x: number, y: number, r: number, s: number, e: number) => {
            const top = scaleStack[scaleStack.length - 1];
            stats.arcs.push({ r, scaleX: top[0], scaleY: top[1] });
            checkNums(x, y, r, s, e);
        },
        ellipse: (
            x: number,
            y: number,
            rx: number,
            ry: number,
            rot: number,
            s: number,
            e: number,
        ) => {
            stats.ellipse++;
            checkNums(x, y, rx, ry, rot, s, e);
        },
        fill: () => {
            stats.fill++;
        },
        stroke: () => {
            stats.stroke++;
        },
        fillText: (_text: string, x: number, y: number) => {
            stats.fillText++;
            checkNums(x, y);
        },
        setLineDash: (segs: number[]) => {
            if (segs.length > 0) stats.nonEmptyDash++;
        },
        setTransform: noop,
        drawImage: () => {
            stats.drawImage++;
        },
        createLinearGradient: (...n: [number, number, number, number]) => {
            checkNums(...n);
            return mockGradient;
        },
        createRadialGradient: (
            x0: number,
            y0: number,
            r0: number,
            x1: number,
            y1: number,
            r1: number,
        ) => {
            checkNums(x0, y0, r0, x1, y1, r1);
            assert(
                r0 >= 0 && r1 > 0,
                `Invalid radial gradient radii: ${r0}, ${r1}`,
            );
            return mockGradient;
        },
    };

    return {
        ctx: raw as unknown as CanvasRenderingContext2D,
        stats,
        assertFiniteCoords: () => {
            for (const n of coords) {
                assert(
                    Number.isFinite(n),
                    `Non-finite canvas coordinate: ${n}`,
                );
            }
        },
    };
}

function makeFrameArgs(
    overrides: Partial<RenderArgs> & Pick<RenderArgs, "scene" | "palette">,
): RenderArgs {
    return {
        ctx: createMockCanvasContext().ctx,
        width: 1440,
        height: 900,
        timeSec: 12,
        dt: 0.016,
        rawProgress: 1,
        reducedMotion: true,
        windCalm: 1,
        searchFocused: false,
        embedded: false,
        pointer: IDLE_POINTER,
        drifters: [],
        lastDriftSpawn: 0,
        frameSeq: 1,
        ...overrides,
    };
}

function renderCheckedFrame(
    overrides: Partial<RenderArgs> & Pick<RenderArgs, "scene" | "palette">,
): void {
    const { ctx, assertFiniteCoords } = createMockCanvasContext();
    renderBotanicalFrame(makeFrameArgs({ ctx, ...overrides }));
    assertFiniteCoords();
}

function isSceneActive(
    runtime: BotanicalRuntimeState,
    scene: BotanicalScene,
    timeSec: number,
    drifters: DrifterList = [],
): boolean {
    return isBotanicalSceneActive({
        runtime,
        rawProgress: 1,
        timeSec,
        scene,
        drifters,
        reducedMotion: false,
        embedded: false,
    });
}

function assertClearsSearchZone(
    scene: BotanicalScene,
    label: string,
    opts: { yMin?: number; yMax?: number; skipGhost?: boolean } = {},
): void {
    // Actual 1440x900 desktop search bar: 580px wide centered at 720px, 50px tall centered at 36dvh (324px).
    const { yMin = 299, yMax = 349, skipGhost = true } = opts;
    for (const b of scene.branches) {
        if (skipGhost && b.ghost) continue;
        for (const p of b.points) {
            const inside = p.x >= 430 && p.x <= 1010 &&
                p.y >= yMin && p.y <= yMax;
            assert(
                !inside,
                `${label}: branch point (${p.x.toFixed(1)}, ${
                    p.y.toFixed(1)
                }) intruded search zone`,
            );
        }
    }
}

Deno.test("loadBotanicalSpecies: lazily resolves each of the 5 concrete species modules", async () => {
    for (const species of SPECIES) {
        const mod = await loadBotanicalSpecies(species);
        assertEquals(mod.species, species);
    }
});

Deno.test("resolveBotanicalViewport: maps embedded previews to 1440px virtual width", () => {
    assertEquals(resolveBotanicalViewport(390, 844, false), {
        sceneWidth: 390,
        sceneHeight: 844,
        renderScale: 1,
    });

    const embedded = resolveBotanicalViewport(440, 247.5, true);
    assertEquals(embedded.sceneWidth, 1440);
    assertEquals(embedded.sceneHeight, 810);
    assert(Math.abs(embedded.renderScale - 440 / 1440) < 1e-6);
});

Deno.test("generateBotanicalScene: mobile (390x844) forms-follow-nature vertical scroll with calligraphic curvature and date clearance", () => {
    for (const species of SPECIES) {
        const scene = generateBotanicalScene(
            MODULES[species],
            390,
            844,
            "2026-11-22",
            false,
        );
        const fgBranches = scene.branches.filter((b) =>
            !b.ghost && !b.midground
        );
        assert(
            fgBranches.length >= 2,
            `${species}: expected at least 2 foreground branches`,
        );
        let minX = Infinity;
        for (const b of scene.branches) {
            if (!b.ghost && !b.parentRef) {
                assert(
                    b.points[0].x >= 390,
                    `${species}: root must enter off right edge (>=390), got ${b.points[0].x}`,
                );
            }
            for (const p of b.points) {
                if (!b.ghost && p.x < minX) minX = p.x;
                assert(
                    p.x >= 32,
                    `${species}: branch clipped near left edge at x=${p.x}`,
                );
                assert(
                    p.y >= 64 && p.y <= 844 * 0.40,
                    `${species}: branch escaped upper canopy (${p.x.toFixed(1)}, ${p.y.toFixed(1)})`,
                );
                if (p.x < 390 * 0.45) {
                    assert(
                        p.y >= 844 * 0.24,
                        `${species}: branch intruded into top-left date block at (${p.x.toFixed(1)}, ${p.y.toFixed(1)})`,
                    );
                }
            }
        }
        assert(
            minX <= 390 * 0.34,
            `${species}: expected generous horizontal reach (minX <= ${390 * 0.34}), got ${minX.toFixed(1)}`,
        );
        assert(
            scene.visitorAnchor && !scene.visitorAnchor.branch.ghost,
            `${species}: visitorAnchor must sit on foreground branch`,
        );

        // Calligraphic curvature contract: main trunk (including 2-segment continuation) must have >= 14px sagitta
        const rootFg = fgBranches.filter((b) => !b.parentRef);
        const primaryRoot = rootFg.reduce((best, b) => {
            const bestSpan = Math.abs(
                best.points[0].x - best.points[best.points.length - 1].x,
            );
            const curSpan = Math.abs(
                b.points[0].x - b.points[b.points.length - 1].x,
            );
            return curSpan > bestSpan ? b : best;
        }, rootFg[0]);
        const continuation = fgBranches.find(
            (b) =>
                b.parentRef?.branch === primaryRoot &&
                b.parentRef.idx === primaryRoot.points.length - 1,
        );
        const trunkPts = continuation
            ? [...primaryRoot.points, ...continuation.points]
            : [...primaryRoot.points];
        const a = trunkPts[0];
        const z = trunkPts[trunkPts.length - 1];
        const chordLen = Math.hypot(z.x - a.x, z.y - a.y);
        let maxSagitta = 0;
        for (const p of trunkPts) {
            const dist = Math.abs(
                (z.y - a.y) * p.x - (z.x - a.x) * p.y + z.x * a.y - z.y * a.x,
            ) / Math.max(1, chordLen);
            if (dist > maxSagitta) maxSagitta = dist;
        }
        assert(
            maxSagitta >= 14,
            `${species}: mobile main trunk looks too straight (sagitta ${maxSagitta.toFixed(1)}px < 14px)`,
        );

        // Top-left date ("十二月") clearance: upper ornaments (y < 200) must stay >= 205px from left edge
        for (const o of scene.ornaments) {
            if (o.ghost) continue;
            const pt = o.branch.points[o.idx];
            if (pt && pt.y < 200) {
                assert(
                    pt.x >= 205,
                    `${species}: upper ornament anchor (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) crowded top-left date`,
                );
            }
        }
    }
});

Deno.test("generateBotanicalScene: embedded 16:9 preview preserves top-right echo without top clipping", () => {
    const viewport = resolveBotanicalViewport(440, 247.5, true);
    for (const species of SPECIES) {
        const scene = generateBotanicalScene(
            MODULES[species],
            viewport.sceneWidth,
            viewport.sceneHeight,
            "2026-11-22",
            true,
        );
        assert(
            scene.branches.some((b) =>
                b.ghost && b.points.some((p) => p.y < 260)
            ),
            `${species}: expected echo branch in embedded preview`,
        );
        for (const b of scene.branches) {
            for (const p of b.points) {
                assert(
                    p.y >= 40,
                    `${species}: embedded branch clipped top edge at y=${p.y}`,
                );
            }
        }
    }
});

Deno.test("buildBotanicalPalette: emits valid rgba strings for all roles in light and dark modes", () => {
    for (const isDark of [false, true]) {
        const pal = buildBotanicalPalette(isDark, "#3b82f6", "rgb(28, 30, 34)");
        assertEquals(pal.isDark, isDark);
        const samples = [
            pal.stroke("ink"),
            pal.stroke("accent", 0.5),
            pal.stroke("sub", 0.8),
            pal.vein("ink"),
            pal.fill("accent"),
            pal.wash("accent"),
            pal.wash("sub"),
            pal.wash("ink"),
            pal.highlight(),
            pal.luminous(),
            pal.goldDust(),
        ];
        for (const s of samples) {
            assert(RGBA_RE.test(s), `Invalid rgba output: ${s}`);
            assert(!s.includes("NaN"), `Unexpected NaN in ${s}`);
        }
    }

    for (
        const [isDark, ink, label] of [
            [false, "#1d1d1f", "light"],
            [true, "#f5f5f7", "dark"],
        ] as const
    ) {
        const rose = buildBotanicalPalette(
            isDark,
            "light-dark(#be123c, #fb7185)",
            ink,
        );
        const [r, , b] = parseRgb(rose.stroke("accent"));
        assert(r > b, `Expected ${label} rose r (${r}) > b (${b})`);
    }

    const darkRose = buildBotanicalPalette(
        true,
        "light-dark(#be123c, #fb7185)",
        "#f5f5f7",
    );
    const darkRoseOverPhoto = buildBotanicalPalette(
        true,
        "light-dark(#be123c, #fb7185)",
        "#f5f5f7",
        true,
    );
    assert(
        alphaOf(darkRoseOverPhoto.stroke("ink")) <
            alphaOf(darkRose.stroke("ink")),
        "Expected Scene Harmony to soften ink alpha over photo wallpapers in dark mode",
    );

    const lightPlum = buildBotanicalPalette(
        false,
        "#be123c",
        "#18181b",
        false,
        10,
        "plum",
    );
    const [inkR, inkG, inkB] = parseRgb(lightPlum.stroke("ink"));
    const [, inkC] = srgbToOklch(inkR, inkG, inkB);
    assert(
        inkB >= inkR && inkC <= 0.01,
        `Expected cool pine-soot ink in light mode (b>=r, C<=0.01), got rgb(${inkR},${inkG},${inkB}) C=${inkC.toFixed(4)}`,
    );
});

Deno.test("renderBotanicalFrame: renders all species across progress and embedded states cleanly", () => {
    const scenarios = [
        { reducedMotion: true, rawProgress: 1, embedded: false },
        { reducedMotion: false, rawProgress: 0.5, embedded: false },
        { reducedMotion: false, rawProgress: 1, embedded: false },
        { reducedMotion: true, rawProgress: 1, embedded: true },
    ];
    const pointer = {
        x: 1100,
        y: 700,
        vx: 100,
        vy: -20,
        lastT: 100,
        lastRustleSpawn: 0,
    };
    const palette = buildBotanicalPalette(false, "#0a66c2", "#1c1e22");
    for (const species of SPECIES) {
        const scene = desktopScene(species, "2026-11-23");
        for (const [idx, s] of scenarios.entries()) {
            renderCheckedFrame({
                scene,
                palette,
                timeSec: 12.5,
                ...s,
                pointer,
                frameSeq: idx + 1,
            });
        }
    }
});

Deno.test("generateBotanicalScene (fern): uses lush 3-frond pinnate composition with fiddlehead croziers and zero rock dome", () => {
    const desktop = desktopScene("fern", "2026-11-27");
    const mainFronds = desktop.branches.filter((b) =>
        b.points[0].y > 500 && b.points.length >= 40
    );
    assertEquals(
        mainFronds.length,
        3,
        "Expected ghost, companion, and hero fronds in desktop fern scene",
    );

    for (let i = 1; i < mainFronds.length; i++) {
        assert(
            mainFronds[i].points[0].x < mainFronds[i - 1].points[0].x,
            `Expected frond ${i} base to sit left of frond ${i - 1} base`,
        );
    }

    const fgTall = mainFronds.filter((b) => !b.ghost);
    assertEquals(fgTall.length, 2);
    const [companion, hero] = fgTall;
    assert(
        hero.points[hero.points.length - 1].x <
            companion.points[companion.points.length - 1].x - 160,
        "Expected wide breathing gap between companion and hero frond tips",
    );

    const fgFernPinnae = desktop.ornaments.filter(
        (o): o is Extract<typeof o, { kind: "fernPinna" }> =>
            o.kind === "fernPinna" && !o.ghost,
    );
    assert(
        fgFernPinnae.length >= 36 && fgFernPinnae.length <= 62,
        `Expected airy ink-wash fern pinna count (36..62), got ${fgFernPinnae.length}`,
    );
    for (const p of fgFernPinnae) {
        assert(
            p.width / p.len <= 0.22,
            `Expected calligraphic fern pinna ratio, got ${p.width / p.len}`,
        );
    }
    const croziers = desktop.ornaments.filter((o) => o.kind === "fernCrozier");
    assert(
        croziers.length <= 1,
        `Expected restrained crozier count (0..1) on desktop fern, got ${croziers.length}`,
    );
    assertEquals(
        desktop.rocks.length,
        0,
        "Expected fern to omit glossy slope rock dome",
    );
});

Deno.test("generateBotanicalScene: attaches visitorAnchor and rewardAnchor only for non-embedded scenes", () => {
    for (const species of SPECIES) {
        const desktop = desktopScene(species, "2026-11-27");
        assert(
            desktop.visitorAnchor !== null,
            `${species}: expected visitorAnchor for non-embedded scene`,
        );
        assert(
            desktop.rewardAnchor !== null,
            `${species}: expected rewardAnchor for non-embedded scene`,
        );

        const embedded = generateBotanicalScene(
            MODULES[species],
            1440,
            810,
            "2026-11-27",
            true,
        );
        assertEquals(embedded.visitorAnchor, null);
        assertEquals(embedded.rewardAnchor, null);
    }
});

Deno.test("renderBotanicalFrame: renders micro-ecology visitors in light and dark modes with valid coords", () => {
    const pointer = {
        x: 1120,
        y: 640,
        vx: 320,
        vy: -40,
        lastT: 100,
        lastRustleSpawn: 0,
    };
    for (const species of SPECIES) {
        const scene = desktopScene(species, "2026-11-27");
        for (const isDark of [false, true]) {
            const palette = rosePalette(isDark);
            for (const reducedMotion of [false, true]) {
                renderCheckedFrame({
                    scene,
                    palette,
                    timeSec: 15,
                    reducedMotion,
                    pointer,
                    runtime: createBotanicalRuntimeState(),
                });
            }
        }
    }
});

Deno.test("triggerBotanicalResonance: handles theme-ripple, quick-capture, and tasks-cleared cleanly", () => {
    const palette = rosePalette(false);
    for (const species of SPECIES) {
        const scene = desktopScene(species, "2026-11-27");
        const runtime = createBotanicalRuntimeState();
        const drifters: DrifterList = [];

        triggerBotanicalResonance(
            runtime,
            "theme-ripple",
            10,
            scene,
            drifters,
            1,
            1,
        );
        for (const [timeSec, frameSeq] of [[10, 1], [10.3, 2]] as const) {
            renderCheckedFrame({
                scene,
                palette,
                timeSec,
                reducedMotion: false,
                drifters,
                frameSeq,
                runtime,
            });
        }

        triggerBotanicalResonance(
            runtime,
            "quick-capture",
            12,
            scene,
            drifters,
            0.14,
            3,
        );
        assert(
            drifters.length >= 1,
            `${species}: expected quick-capture to spawn a drifter`,
        );

        triggerBotanicalResonance(
            runtime,
            "tasks-cleared",
            14,
            scene,
            drifters,
            1,
            4,
        );
        assertEquals(runtime.awakened, true);
        renderCheckedFrame({
            scene,
            palette,
            timeSec: 15.2,
            reducedMotion: false,
            searchFocused: true,
            drifters,
            frameSeq: 5,
            runtime,
        });
    }
});

Deno.test("resolveSolarTerm & resolveBotanicalSpecies: selects seasonal pool and snow season accurately", () => {
    const xiaxue = resolveSolarTerm("2026-11-27");
    assertEquals(xiaxue.term, "小雪");
    assertEquals(xiaxue.season, "winter");
    assertEquals(xiaxue.isSnowSeason, true);

    const springTerm = resolveSolarTerm("2026-04-06");
    assertEquals(springTerm.season, "spring");
    assertEquals(springTerm.isSnowSeason, false);

    const cases: ReadonlyArray<
        readonly [string, string, readonly ConcreteBotanicalSpecies[]]
    > = [
        ["2026-04-06", "spring", ["fern", "eucalyptus"]],
        ["2026-07-10", "summer", ["eucalyptus", "fern"]],
        ["2026-10-12", "autumn", ["ginkgo", "maple"]],
        ["2026-11-27", "winter", ["plum", "eucalyptus"]],
    ];
    for (const [dateKey, season, pool] of cases) {
        assertEquals(resolveSolarTerm(dateKey).season, season);
        assert(pool.includes(resolveBotanicalSpecies("auto", dateKey)));
    }
});

Deno.test("buildBotanicalPalette & resolveDiurnalWindScale: supports dawn/day/dusk/night safely", () => {
    for (const hour of [6, 12, 18, 23]) {
        const pal = rosePalette(false, false, hour);
        assert(RGBA_RE.test(pal.stroke("ink")));
        assert(RGBA_RE.test(pal.wash("sub")));
        const scale = resolveDiurnalWindScale(hour);
        assert(scale > 0 && scale <= 1);
    }
    assert(resolveDiurnalWindScale(23) < resolveDiurnalWindScale(12));
});

Deno.test("renderBotanicalFrame: supports left-mirrored layout, snow cushions, and search-submit with zero solar-term seal", () => {
    const palette = rosePalette(false, false, 18);
    const pointer = {
        x: 240,
        y: 620,
        vx: 160,
        vy: -20,
        lastT: 100,
        lastRustleSpawn: 0,
    };
    for (const species of SPECIES) {
        const scene = desktopScene(species, "2026-11-27");
        const runtime = createBotanicalRuntimeState();
        const drifters: DrifterList = [];
        triggerBotanicalResonance(
            runtime,
            "search-submit",
            10,
            scene,
            drifters,
            1,
            1,
        );
        renderCheckedFrame({
            scene,
            palette,
            timeSec: 10.4,
            reducedMotion: false,
            pointer,
            drifters,
            runtime,
            sceneSide: "left",
        });
    }

    // Empty synthetic scene at rawProgress=1 with solidSurface=true must emit 0 fill/stroke/fillText (zero corner seal)
    const emptyScene: BotanicalScene = {
        species: "plum",
        module: MODULES.plum,
        side: "right",
        archetype: 0,
        branches: [],
        ornaments: [],
        rocks: [],
        scale: 1,
        visitorAnchor: null,
        rewardAnchor: null,
    };
    for (const isDark of [false, true]) {
        const solidPal = rosePalette(isDark, false, 12, "plum", {
            solidSurface: true,
        });
        const { ctx, stats } = createMockCanvasContext();
        renderBotanicalFrame(
            makeFrameArgs({ ctx, scene: emptyScene, palette: solidPal }),
        );
        assertEquals(
            stats.fill,
            0,
            `dark=${isDark}: expected 0 fill calls on empty finished frame (no seal)`,
        );
        assertEquals(
            stats.stroke,
            0,
            `dark=${isDark}: expected 0 stroke calls on empty finished frame (no seal)`,
        );
        assertEquals(
            stats.fillText,
            0,
            `dark=${isDark}: expected 0 fillText calls on empty finished frame`,
        );
    }
});

Deno.test("botanical evolution: OKLCH palette, non-destructive feibai, phenology, fern rock, and idle sleep", () => {
    const pal = buildBotanicalPalette(
        false,
        "oklch(0.54 0.16 25)",
        "#1d1d1f",
    );
    for (
        const sample of [
            pal.waterline("accent"),
            pal.inkGrade("jiao"),
            pal.inkGrade("qing"),
        ]
    ) {
        assert(RGBA_RE.test(sample));
    }

    // Branch feibai must not use destination-out on main canvas
    const { ctx, stats } = createMockCanvasContext();
    const plum = desktopScene("plum", "2026-12-22");
    renderBotanicalFrame(makeFrameArgs({ ctx, scene: plum, palette: pal }));
    assert(
        !stats.compositeOps.includes("destination-out"),
        "Branch feibai must not use destination-out on main canvas",
    );

    // Idle sleep & gust wakeup
    const runtime = createBotanicalRuntimeState();
    assertEquals(isSceneActive(runtime, plum, 10), false);
    triggerBotanicalGust(runtime, 10, 0.85, 4.6);
    assertEquals(isSceneActive(runtime, plum, 11), true);
    assert(nextBotanicalWakeDelayMs(runtime, 15) >= 250);

    // Ginkgo phenology: Frost (霜降) has significantly more golden accent/sub leaves than early summer
    const ginkgoFrost = desktopScene("ginkgo", "2026-10-25");
    const ginkgoSummer = desktopScene("ginkgo", "2026-05-10");
    const goldCount = (s: BotanicalScene) =>
        s.ornaments.filter((o) =>
            !o.ghost && (o.tint === "accent" || o.tint === "sub")
        ).length;
    assert(
        goldCount(ginkgoFrost) > goldCount(ginkgoSummer),
        `Expected Frost ginkgo golden leaves (${
            goldCount(ginkgoFrost)
        }) > Summer (${goldCount(ginkgoSummer)})`,
    );

    // Plum phenology: 立春 has higher open-blossom share than 冬至
    const plumSpring = desktopScene("plum", "2026-02-06");
    const blossomCount = (s: BotanicalScene) =>
        s.ornaments.filter((o) => !o.ghost && o.kind === "plumBlossom").length;
    assert(
        blossomCount(plumSpring) > blossomCount(plum),
        `Expected 立春 plum blossoms (${blossomCount(plumSpring)}) > 冬至 (${
            blossomCount(plum)
        })`,
    );

    // Fern omits glossy rock dome on wide desktop
    const wideFern = desktopScene("fern", "2026-07-10");
    assertEquals(wideFern.rocks.length, 0);

    // Generating with dockInsets emits valid finite coordinates
    const dockedPlum = desktopScene("plum", "2026-02-06", undefined, {
        top: 0,
        right: 64,
        bottom: 56,
        left: 0,
    });
    renderCheckedFrame({
        scene: dockedPlum,
        palette: pal,
        timeSec: 14,
        frameSeq: 2,
    });
});

Deno.test("museum pass: zero dashed lines, goldDust, and trunk weight", () => {
    const palLight = rosePalette(false);
    const palDark = buildBotanicalPalette(true, "#fb7185", "#f5f5f7");
    for (const s of [palLight.goldDust(), palDark.goldDust()]) {
        assert(RGBA_RE.test(s), `Invalid rgba: ${s}`);
    }

    for (const sp of ["plum", "maple", "ginkgo"] as const) {
        const scene = desktopScene(sp, "2026-04-05");
        const hero = scene.branches.find((b) => !b.ghost && !b.parentRef);
        assert(hero, `${sp}: expected hero trunk`);
        assert(
            hero.widthStart >= 6 * scene.scale,
            `${sp}: expected calligraphic trunk widthStart >= 6*S, got ${hero.widthStart}`,
        );
        const minTip = Math.min(...scene.branches.map((b) => b.widthEnd));
        assert(
            minTip <= 0.75 * scene.scale,
            `${sp}: expected fine twig widthEnd <= 0.75*S, got ${minTip}`,
        );
    }

    for (const dateKey of ["2026-04-05", "2026-11-22"]) {
        const scene = desktopScene("plum", dateKey);
        for (const isDark of [false, true]) {
            const { ctx, stats, assertFiniteCoords } =
                createMockCanvasContext();
            renderBotanicalFrame(
                makeFrameArgs({ ctx, scene, palette: rosePalette(isDark) }),
            );
            assertFiniteCoords();
            assertEquals(
                stats.fillText,
                0,
                `${dateKey} (dark=${isDark}): finished frame must not call fillText`,
            );
            assertEquals(
                stats.nonEmptyDash,
                0,
                `${dateKey} (dark=${isDark}): finished frame must not use dashed strokes`,
            );
        }
    }
});

Deno.test("museum polish: intrinsic species color harmony and search clearance", () => {
    const harmonyCases: ReadonlyArray<
        readonly [
            ConcreteBotanicalSpecies,
            string,
            (r: number, g: number, b: number) => boolean,
            string,
        ]
    > = [
        [
            "ginkgo",
            "#be123c",
            (r, g, b) => r > b && g > b * 1.25,
            "golden ginkgo accent under rose theme",
        ],
        [
            "eucalyptus",
            "#be123c",
            (r, g) => g > r,
            "cool celadon eucalyptus accent (g > r) under rose theme",
        ],
        [
            "eucalyptus",
            "#0a66c2",
            (r, g) => g > r,
            "cool celadon eucalyptus accent (g > r) under blue theme",
        ],
        [
            "maple",
            "#0a66c2",
            (r, g, b) => r > g && r > b,
            "warm crimson maple accent even under blue theme",
        ],
        [
            "fern",
            "#be123c",
            (r, g, b) => g > r && g > b,
            "lush green fern accent even under rose theme",
        ],
        [
            "fern",
            "#0a66c2",
            (r, g, b) => g > r && g > b,
            "lush green fern accent even under blue theme",
        ],
        [
            "plum",
            "#be123c",
            (r, g, b) => r > g && r > b,
            "crimson plum accent under rose theme",
        ],
        [
            "plum",
            "#0a66c2",
            (r, g, b) => r > g && r > b,
            "crimson/pink plum accent even under blue theme",
        ],
    ];
    for (const [species, accentHex, check, desc] of harmonyCases) {
        const pal = buildBotanicalPalette(
            false,
            accentHex,
            "#1d1d1f",
            false,
            12,
            species,
        );
        const [r, g, b] = parseRgb(pal.stroke("accent"));
        assert(check(r, g, b), `Expected ${desc}, got (${r},${g},${b})`);
    }

    const mapleScene = desktopScene("maple", "2026-10-23");
    assertClearsSearchZone(mapleScene, "Maple", {
        skipGhost: false,
    });
    assert(mapleScene.bounds && mapleScene.visitorAnchor);
    for (const ff of mapleScene.visitorAnchor.fireflies) {
        assert(
            ff.x >= mapleScene.bounds.minX && ff.x <= mapleScene.bounds.maxX &&
                ff.y >= mapleScene.bounds.minY &&
                ff.y <= mapleScene.bounds.maxY,
            `Maple firefly (${ff.x.toFixed(1)}, ${
                ff.y.toFixed(1)
            }) must hover within canopy bounds`,
        );
    }
    assertClearsSearchZone(desktopScene("plum", "2026-02-04"), "Plum", {
        skipGhost: false,
    });
});

Deno.test("minimalist折枝 atmosphere: renders contourless air washes with zero moon disc or mountain ridge curves", () => {
    const captureAtmosphereCalls = (
        width: number,
        height: number,
        embedded: boolean,
        overPhoto: boolean,
        isDark: boolean,
    ) => {
        const { ctx, stats, assertFiniteCoords } = createMockCanvasContext();
        const palette = buildBotanicalPalette(
            isDark,
            isDark ? "#fb7185" : "#be123c",
            isDark ? "#f5f5f7" : "#1d1d1f",
            overPhoto,
        );
        const scene = generateBotanicalScene(
            MODULES.plum,
            width,
            height,
            "2026-11-22",
            embedded,
        );
        renderBotanicalFrame(
            makeFrameArgs({ ctx, scene, width, height, embedded, palette }),
        );
        assertFiniteCoords();
        return { arcCalls: stats.arcs, curveCalls: stats.curves };
    };

    const countWideEllipses = (
        arcs: ReadonlyArray<{ r: number; scaleX: number; scaleY: number }>,
    ) => arcs.filter((a) => Math.abs(a.scaleY / a.scaleX) < 0.75 && a.r >= 120)
        .length;

    for (const isDark of [false, true]) {
        for (
            const [width, height, embedded] of [
                [1440, 900, false],
                [390, 844, false],
                [1440, 810, true],
            ] as const
        ) {
            const tag =
                `${width}x${height} (dark=${isDark}, embedded=${embedded})`;
            const plain = captureAtmosphereCalls(
                width,
                height,
                embedded,
                false,
                isDark,
            );
            const overPhoto = captureAtmosphereCalls(
                width,
                height,
                embedded,
                true,
                isDark,
            );

            assertEquals(
                plain.curveCalls,
                overPhoto.curveCalls,
                `${tag}: expected zero mountain ridge or cloud ribbon curves in drawAtmosphericStage`,
            );
            const circularLargeArcs = plain.arcCalls.filter((a) =>
                Math.abs(Math.abs(a.scaleY / a.scaleX) - 1) < 0.05 && a.r >= 52
            );
            assertEquals(
                circularLargeArcs.length,
                0,
                `${tag}: expected no circular moon disc or circular halo arcs`,
            );
            const plainEllipses = countWideEllipses(plain.arcCalls);
            const photoEllipses = countWideEllipses(overPhoto.arcCalls);
            assert(
                plainEllipses >= photoEllipses + 2,
                `${tag}: expected >=2 contourless air washes (${plainEllipses} vs ${photoEllipses})`,
            );
        }
    }
});

Deno.test("phase 1+2 contract: all 5 species clear wide search zone, local band adaptation & gongbi-line, solidSurface suppresses air wash", () => {
    for (const species of SPECIES) {
        assertClearsSearchZone(
            desktopScene(species, "2026-06-21"),
            `${species} non-ghost`,
        );
    }

    const splitBands = {
        left: { lightness: 0.78, spread: 0.10 },
        right: { lightness: 0.24, spread: 0.25 },
    };
    for (
        const [input, expected] of [
            [
                {
                    overPhoto: true,
                    scheme: "light",
                    sceneSide: "right",
                    backdropBands: splitBands,
                },
                { isDark: true, photoStyle: "gongbi-line" },
            ],
            [
                {
                    overPhoto: true,
                    scheme: "dark",
                    sceneSide: "left",
                    backdropBands: splitBands,
                },
                { isDark: false, photoStyle: "silk-wash" },
            ],
            [
                {
                    overPhoto: false,
                    scheme: "light",
                    sceneSide: "right",
                    backdropBands: splitBands,
                    solidSurface: true,
                },
                { isDark: false, photoStyle: "xuan", solidSurface: true },
            ],
        ] as const
    ) {
        const res = resolveBotanicalBackdropAdaptation(input);
        assertEquals(res.isDark, expected.isDark);
        assertEquals(res.photoStyle, expected.photoStyle);
        if ("solidSurface" in expected) {
            assertEquals(res.solidSurface, expected.solidSurface);
        }
    }

    const silkPal = buildBotanicalPalette(
        true,
        "#fb7185",
        "#f5f5f7",
        true,
        12,
        "plum",
        { photoSpread: 0.08 },
    );
    const gongbiPal = buildBotanicalPalette(
        true,
        "#fb7185",
        "#f5f5f7",
        true,
        12,
        "plum",
        { photoSpread: 0.25 },
    );
    assertEquals(silkPal.photoStyle, "silk-wash");
    assertEquals(gongbiPal.photoStyle, "gongbi-line");
    assert(
        alphaOf(gongbiPal.wash("accent")) < alphaOf(silkPal.wash("accent")),
        "Expected gongbi-line to soften wash alpha over busy photos",
    );

    const calmDarkPal = buildBotanicalPalette(
        true,
        "#f59e0b",
        "#f5f5f7",
        true,
        20,
        "ginkgo",
        { photoSpread: 0.04 },
    );
    const busyDarkPal = buildBotanicalPalette(
        true,
        "#f59e0b",
        "#f5f5f7",
        true,
        20,
        "ginkgo",
        { photoSpread: 0.22 },
    );
    assert(
        alphaOf(calmDarkPal.stroke("accent")) >
            alphaOf(busyDarkPal.stroke("accent")),
        "Calm dark wallpapers must preserve higher botanical stroke vitality than busy dark photos",
    );
    assert(
        alphaOf(calmDarkPal.wash("accent")) >
            alphaOf(busyDarkPal.wash("accent")) * 2,
        "Calm dark silk-wash must preserve wash vitality compared to busy gongbi-line",
    );
    const ginkgoScene = desktopScene("ginkgo", "2026-10-20");
    const calmDarkRec = createMockCanvasContext();
    renderBotanicalFrame(
        makeFrameArgs({
            ctx: calmDarkRec.ctx,
            scene: ginkgoScene,
            palette: calmDarkPal,
        }),
    );
    assert(
        calmDarkRec.stats.compositeOps.includes("screen"),
        "Calm dark silk-wash wallpaper must retain gentle screen accent halo",
    );
    const busyDarkRec = createMockCanvasContext();
    renderBotanicalFrame(
        makeFrameArgs({
            ctx: busyDarkRec.ctx,
            scene: ginkgoScene,
            palette: busyDarkPal,
        }),
    );
    assert(
        !busyDarkRec.stats.compositeOps.includes("screen"),
        "Busy dark gongbi-line photo must suppress screen accent halo",
    );

    const solidPal = rosePalette(false, false, 12, "plum", {
        solidSurface: true,
    });
    assertEquals(solidPal.solidSurface, true);
    const { ctx: solidCtx, stats: solidStats } = createMockCanvasContext();
    renderBotanicalFrame(
        makeFrameArgs({
            ctx: solidCtx,
            scene: desktopScene("plum", "2026-11-22"),
            palette: solidPal,
        }),
    );
    assertEquals(
        solidStats.arcs.filter((a) => a.r >= 120).length,
        0,
        "Expected solidSurface to suppress atmospheric bokeh washes",
    );
});

Deno.test("phase 3 contract: non-mirrored left-side geometry, 5x3 archetypes, always-present visitor, and AI resonance", () => {
    const leftPlum = desktopScene("plum", "2026-11-27", { sceneSide: "left" });
    assertEquals(leftPlum.side, "left");
    const leftHero = leftPlum.branches.find((b) => !b.ghost && !b.parentRef);
    assert(leftHero, "Expected hero branch in left-side plum");
    assert(
        leftHero.points[0].x < 720,
        `Expected left-side plum root x < 720, got ${leftHero.points[0].x}`,
    );

    const { ctx: leftCtx, stats: leftStats, assertFiniteCoords: checkLeft } =
        createMockCanvasContext();
    renderBotanicalFrame(
        makeFrameArgs({
            ctx: leftCtx,
            scene: leftPlum,
            palette: rosePalette(false),
            sceneSide: "left",
        }),
    );
    checkLeft();
    assertEquals(
        leftStats.translates.filter(([x, y]) => x === 1440 && y === 0).length,
        0,
        "Expected parameter-level left-side scene to render without full-canvas mirror translate(width, 0)",
    );

    const archetypes: readonly BotanicalArchetype[] = [0, 1, 2];
    for (const species of SPECIES) {
        assertEquals(BOTANICAL_ARCHETYPE_NAMES[species].length, 3);
        for (const arch of archetypes) {
            assertEquals(
                resolveBotanicalArchetype(species, "2026-11-27", arch),
                arch,
            );
            const scene = desktopScene(species, "2026-11-27", {
                archetype: arch,
            });
            assertEquals(scene.archetype, arch);
            assertClearsSearchZone(scene, `${species} arch=${arch}`);
            if (species === "fern") {
                assertEquals(
                    scene.rocks.length,
                    0,
                    `fern arch=${arch}: expected zero rock dome`,
                );
            }
        }
    }

    const runtime = createBotanicalRuntimeState();
    triggerBotanicalGust(runtime, 10, 0.9, 4.6);
    triggerBotanicalResonance(runtime, "ai-thinking", 11, leftPlum, [], 1, 1);
    assertEquals(runtime.gustDurationSec, 0);
    assertEquals(runtime.breezeImpulseStrength, 0);
    triggerBotanicalResonance(runtime, "ai-complete", 14, leftPlum, [], 1, 2);
    assert(runtime.breezeImpulseStrength > 0);
    assertEquals(runtime.haloPulseStartSec, 14);
});

Deno.test("audit regression: resonance settles to idle across all species/themes, luminous stays bright, geometry anchors cleanly, and lazy boundaries hold", async () => {
    for (const isDark of [false, true]) {
        const pal = rosePalette(isDark);
        for (const species of SPECIES) {
            const scene = desktopScene(species, "2026-11-28");
            for (
                const kind of [
                    "search-submit",
                    "quick-capture",
                    "task-completed",
                ] as const
            ) {
                const rt = createBotanicalRuntimeState();
                const drifters: DrifterList = [];
                triggerBotanicalResonance(rt, kind, 10, scene, drifters, 1, 1, {
                    isDark,
                });
                let t = 10.016;
                const { ctx } = createMockCanvasContext();
                for (let i = 0; i < 160; i++, t += 0.2) {
                    renderBotanicalFrame(
                        makeFrameArgs({
                            ctx,
                            scene,
                            timeSec: t,
                            dt: 0.05,
                            reducedMotion: false,
                            palette: pal,
                            drifters,
                            lastDriftSpawn: 999,
                            frameSeq: i + 2,
                            runtime: rt,
                        }),
                    );
                }
                const tag = `dark=${isDark} ${species} ${kind}`;
                assertEquals(
                    rt.visitorMode,
                    "perched",
                    `${tag}: visitorMode must return to perched`,
                );
                assertEquals(
                    rt.dewState,
                    "hanging",
                    `${tag}: dewState must return to hanging`,
                );
                assertEquals(
                    isSceneActive(rt, scene, t, drifters),
                    false,
                    `${tag}: scene must settle to idle`,
                );
            }
        }
    }

    const leftPlum = desktopScene("plum", "2026-11-28", { sceneSide: "left" });
    const leftRt = createBotanicalRuntimeState();
    triggerBotanicalResonance(leftRt, "search-submit", 10, leftPlum, [], 1, 1, {
        isDark: false,
    });
    assertEquals(leftRt.visitorMode, "departing");
    assert(
        leftRt.visitorVx > 0,
        `Expected left-side visitorVx > 0, got ${leftRt.visitorVx}`,
    );

    for (const isDark of [false, true]) {
        const [r, g, b] = parseRgb(rosePalette(isDark).luminous(0.9));
        assert(
            r >= 220 && g >= 220 && b >= 220,
            `dark=${isDark}: luminous must stay bright, got (${r},${g},${b})`,
        );
    }

    const hangingPlum = desktopScene("plum", "2026-11-28", { archetype: 2 });
    const hangingHero = hangingPlum.branches.find((b) =>
        !b.ghost && !b.parentRef
    );
    assert(hangingHero, "Expected hero branch for hanging plum");
    assert(
        hangingHero.points[0].x >= 1440,
        `Expected hanging plum root off right edge (>=1440), got ${
            hangingHero.points[0].x
        }`,
    );

    for (
        const species of ["plum", "ginkgo", "eucalyptus", "fern"] as const
    ) {
        const mobile = generateBotanicalScene(
            MODULES[species],
            390,
            844,
            "2026-11-28",
            false,
        );
        for (const b of mobile.branches) {
            if (b.ghost || b.parentRef) continue;
            assert(
                b.points[0].x >= 390,
                `mobile ${species}: expected root off right edge (>=390), got (${
                    b.points[0].x.toFixed(1)
                }, ${b.points[0].y.toFixed(1)})`,
            );
        }
    }

    // Lazy-load boundary guards
    const boundaryGuards: ReadonlyArray<
        readonly [string, readonly string[], string]
    > = [
        [
            "../searcher/AppearancePicker.tsx",
            ["botanical-engine", "./botanical", "../wallpaper/botanical"],
            "AppearancePicker must import solar-terms.ts rather than botanical runtime",
        ],
        [
            "../searcher/BotanicalSceneChoices.tsx",
            ["botanical-engine", "../wallpaper/botanical"],
            "BotanicalSceneChoices must not import botanical canvas runtime",
        ],
        [
            "./BotanicalSceneCanvas.tsx",
            ["./species/", "./botanical/species/"],
            "BotanicalSceneCanvas must not statically import species modules",
        ],
        [
            "./botanical/index.ts",
            ["./species/"],
            "botanical/index.ts must not statically import species modules",
        ],
    ];
    for (const [relPath, forbidden, message] of boundaryGuards) {
        const source = await Deno.readTextFile(
            new URL(relPath, import.meta.url),
        );
        for (const token of forbidden) {
            assert(!source.includes(token), message);
        }
    }
});

Deno.test("motion naturalness & performance: asymmetric gust, wind spring, returning sleep, firefly phase, worldCache reuse, and offscreen cache", () => {
    // 1. Asymmetric gust envelope: 0 at start/end, peaks early (u ≈ 0.27), smoothly tapers
    const gustRt = createBotanicalRuntimeState();
    triggerBotanicalGust(gustRt, 10, 1.0, 4.0);
    assertEquals(evalGustEnvelope(gustRt, 10, 1), 0);
    assertEquals(evalGustEnvelope(gustRt, 14, 1), 0);
    const earlyPeak = evalGustEnvelope(gustRt, 10 + 4 * 0.27, 1);
    const midVal = evalGustEnvelope(gustRt, 10 + 4 * 0.65, 1);
    const tailVal = evalGustEnvelope(gustRt, 10 + 4 * 0.98, 1);
    assert(earlyPeak > 0.95, `Expected early peak > 0.95, got ${earlyPeak}`);
    assert(
        earlyPeak > midVal && midVal > tailVal && tailVal < 0.05,
        `Expected smooth asymmetric decay: peak=${earlyPeak}, mid=${midVal}, tail=${tailVal}`,
    );

    // 2. Unified wind spring: rapid double resonance accumulates velocity without position jump & settles to 0
    const springRt = createBotanicalRuntimeState();
    const plum = desktopScene("plum", "2026-11-28");
    triggerBotanicalResonance(springRt, "theme-ripple", 10, plum, [], 1, 1);
    assertEquals(stepBotanicalWindSpring(springRt, 0.016, false), 0);
    assert(stepBotanicalWindSpring(springRt, 0.016, false) > 0);
    const posBeforeSecond = springRt.windPos;
    triggerBotanicalResonance(springRt, "search-submit", 10.05, plum, [], 1, 2);
    assertEquals(
        springRt.windPos,
        posBeforeSecond,
        "Second resonance must not jump windPos discontinuously",
    );
    for (let i = 0; i < 200; i++) {
        stepBotanicalWindSpring(springRt, 0.05, false);
    }
    assertEquals(springRt.windPos, 0);
    assertEquals(springRt.windVel, 0);

    // 3. Returning visitor sleeps during hidden wait (0..showAt) and schedules wakeup
    const retRt = createBotanicalRuntimeState();
    retRt.visitorMode = "returning";
    retRt.visitorStateStartSec = 20;
    assertEquals(getVisitorReturnShowSec(plum), 16.5);
    assertEquals(
        isSceneActive(retRt, plum, 22),
        false,
        "Returning sparrow must allow idle sleep during hidden wait",
    );
    const wakeDelay = nextBotanicalWakeDelayMs(retRt, 22, plum);
    assert(
        wakeDelay >= 14_000 && wakeDelay <= 15_000,
        `Expected wake delay ~14500ms, got ${wakeDelay}`,
    );
    assertEquals(
        isSceneActive(retRt, plum, 20 + 17.0),
        true,
        "Returning sparrow must be active during final 1.5s arc landing",
    );

    // 4. Firefly simulation clock advances only by dt (no teleport after 20s sleep)
    const ffRt = createBotanicalRuntimeState();
    const darkPal = buildBotanicalPalette(true, "#fb7185", "#f5f5f7");
    const { ctx: ffCtx } = createMockCanvasContext();
    const ffBase = makeFrameArgs({
        ctx: ffCtx,
        scene: plum,
        reducedMotion: false,
        palette: darkPal,
        lastDriftSpawn: 999,
        runtime: ffRt,
    });
    renderBotanicalFrame({ ...ffBase, timeSec: 10, frameSeq: 1 });
    const simBeforeSleep = ffRt.fireflySimSec;
    renderBotanicalFrame({ ...ffBase, timeSec: 30, frameSeq: 2 });
    assert(
        Math.abs(ffRt.fireflySimSec - (simBeforeSleep + 0.016)) < 1e-6,
        "fireflySimSec must advance by dt, not wall-clock sleep delta",
    );

    // 5. worldCache zero-allocation reuse & scene.bounds mirrored correctly
    const firstWorldRef = plum.branches[0].worldCache;
    const firstSampleRef = firstWorldRef?.[0];
    assert(firstWorldRef && firstSampleRef);
    renderBotanicalFrame({ ...ffBase, timeSec: 30.1, frameSeq: 3 });
    assertEquals(
        plum.branches[0].worldCache,
        firstWorldRef,
        "Expected worldCache array to be reused in-place",
    );
    assertEquals(
        plum.branches[0].worldCache?.[0],
        firstSampleRef,
        "Expected WorldSample elements to be reused in-place",
    );
    assert(plum.bounds && plum.bounds.minX > 400 && plum.bounds.maxX >= 1400);
    const leftPlum = desktopScene("plum", "2026-11-28", { sceneSide: "left" });
    assert(
        leftPlum.bounds && leftPlum.bounds.minX < 100 &&
            leftPlum.bounds.maxX < 1040,
        "Expected left-side scene.bounds to be mirrored",
    );

    // 6. Offscreen render cache: bakes atmosphere, rocks & finished ornaments once, stamps on subsequent frames, invalidates on palette swap
    const fernBase = desktopScene("fern", "2026-07-10");
    const fern: BotanicalScene = {
        ...fernBase,
        rocks: [
            {
                points: [
                    { x: 1420, y: 900 },
                    { x: 1280, y: 900 },
                    { x: 1320, y: 860 },
                    { x: 1380, y: 850 },
                    { x: 1420, y: 876 },
                ],
                mossDots: [{ x: 1350, y: 862, rx: 3.5, ry: 1.6, rot: -0.2 }],
                t0: 0,
                t1: 0.28,
            },
        ],
    };
    let surfacesCreated = 0;
    const mockFactory: SurfaceFactory = (w, h) => {
        surfacesCreated++;
        return {
            canvas: { width: w, height: h } as unknown as HTMLCanvasElement,
            ctx: createMockCanvasContext().ctx,
        };
    };
    const renderCache = createBotanicalRenderCache(mockFactory);
    const palA = rosePalette(false);
    const palB = buildBotanicalPalette(true, "#fb7185", "#f5f5f7");
    const { ctx: mainCtx, stats: mainStats } = createMockCanvasContext();
    const cacheArgs = makeFrameArgs({
        ctx: mainCtx,
        scene: fern,
        palette: palA,
        cache: renderCache,
        dpr: 2,
    });
    renderBotanicalFrame(cacheArgs);
    const bakedAfterFrame1 = surfacesCreated;
    assert(
        bakedAfterFrame1 >= 2 + fern.ornaments.length,
        `Expected atmosphere + rocks + ornaments baked, got ${bakedAfterFrame1}`,
    );
    assert(mainStats.drawImage >= bakedAfterFrame1);

    // Frame 2 with same palette must reuse all cached surfaces (0 new surfaces created)
    renderBotanicalFrame({ ...cacheArgs, frameSeq: 2 });
    assertEquals(
        surfacesCreated,
        bakedAfterFrame1,
        "Frame 2 must hit offscreen cache without allocating new surfaces",
    );

    // Frame 3 with new palette must invalidate and re-bake
    renderBotanicalFrame({ ...cacheArgs, palette: palB, frameSeq: 3 });
    assert(
        surfacesCreated > bakedAfterFrame1,
        "Palette change must invalidate and re-bake offscreen cache",
    );
});

Deno.test("micro-ecology visitors (Route A exclusive 5-species) are always present across all dates on non-embedded scenes", () => {
    const expectedKind: Record<ConcreteBotanicalSpecies, string> = {
        plum: "sparrow",
        maple: "dragonfly",
        ginkgo: "butterfly",
        eucalyptus: "dew-or-firefly",
        fern: "damselfly",
    };

    for (const dateKey of ["2026-04-06", "2026-10-25", "2026-11-29"]) {
        for (const species of SPECIES) {
            const scene = desktopScene(species, dateKey);
            assert(
                scene.visitorAnchor !== null,
                `${species} (${dateKey}) must have visitorAnchor`,
            );
            assertEquals(
                scene.visitorAnchor.kind,
                expectedKind[species],
                `${species} (${dateKey}) must use its exclusive Route A visitor`,
            );

            if (species === "plum" && scene.visitorAnchor.kind === "sparrow") {
                assert(
                    scene.visitorAnchor.blossomAnchor !== undefined,
                    `plum (${dateKey}) must attach seasonal blossomAnchor`,
                );
            }
            if (
                species === "eucalyptus" &&
                scene.visitorAnchor.kind === "dew-or-firefly"
            ) {
                assert(
                    scene.visitorAnchor.silkThread !== undefined,
                    `eucalyptus (${dateKey}) must attach coupled morning silkThread`,
                );
            }
            if (species === "fern" && scene.visitorAnchor.kind === "damselfly") {
                assert(
                    scene.visitorAnchor.dew !== undefined,
                    `fern (${dateKey}) must retain woodland dew anchor alongside damselfly`,
                );
            }

            // Resonance startles flying visitors and drops dew on eucalyptus/fern
            const resRt = createBotanicalRuntimeState();
            assertEquals(resRt.awakened, false);
            triggerBotanicalResonance(
                resRt,
                "search-submit",
                10,
                scene,
                [],
                1,
                1,
                { isDark: false },
            );
            if (species === "eucalyptus") {
                assertEquals(resRt.dewState, "falling");
            } else {
                assertEquals(
                    resRt.visitorMode,
                    "departing",
                    `${species} (${dateKey}) flying visitor must startle on search-submit`,
                );
                if (species === "fern") {
                    assertEquals(
                        resRt.dewState,
                        "falling",
                        `fern (${dateKey}) must also drop dew on search-submit in light mode`,
                    );
                }
            }

            // Render at rawProgress=1 across light/dark and left/right with finite coords
            for (const isDark of [false, true]) {
                const pal = rosePalette(isDark);
                const renderRt = createBotanicalRuntimeState();
                const { ctx, assertFiniteCoords } = createMockCanvasContext();
                renderBotanicalFrame(
                    makeFrameArgs({
                        ctx,
                        scene,
                        palette: pal,
                        reducedMotion: false,
                        timeSec: 12,
                        dt: 0.05,
                        rawProgress: 1,
                        lastDriftSpawn: 999,
                        frameSeq: 2,
                        runtime: renderRt,
                    }),
                );
                assertFiniteCoords();
                if (species !== "eucalyptus") {
                    assert(
                        renderRt.visitorX !== 0 || renderRt.visitorY !== 0,
                        `${species} (${dateKey}, dark=${isDark}) must track perched visitor position at rawProgress=1`,
                    );
                }
            }

            // Left-side mirrored scene renders cleanly
            const leftScene = desktopScene(species, dateKey, {
                sceneSide: "left",
            });
            renderCheckedFrame({
                scene: leftScene,
                palette: rosePalette(false),
                timeSec: 12,
                reducedMotion: false,
                sceneSide: "left",
                lastDriftSpawn: 999,
                runtime: createBotanicalRuntimeState(),
            });

            // Embedded preview scenes still omit visitors
            const embeddedScene = generateBotanicalScene(
                MODULES[species],
                320,
                200,
                dateKey,
                true,
            );
            assertEquals(embeddedScene.visitorAnchor, null);
        }
    }

    // Eucalyptus silkThread must suppress cleanly under solidSurface
    const euc = desktopScene("eucalyptus", "2026-07-10");
    renderCheckedFrame({
        scene: euc,
        palette: rosePalette(false, false, 12, "eucalyptus", {
            solidSurface: true,
        }),
        timeSec: 12,
        reducedMotion: false,
        lastDriftSpawn: 999,
        runtime: createBotanicalRuntimeState(),
    });
});

Deno.test("visual constitution: lower-right restraint, ink-led balance, and ornament budgets across species", () => {
    const W = 1440;
    const H = 900;
    const ranges: Record<
        "maple" | "eucalyptus" | "fern",
        readonly [number, number]
    > = {
        maple: [16, 26],
        eucalyptus: [18, 30],
        fern: [36, 62],
    };

    for (const species of SPECIES) {
        const scene = desktopScene(species, "2026-10-23");
        const fgBranches = scene.branches.filter((b) => !b.ghost);
        let minX = Infinity;
        let minY = Infinity;
        for (const b of fgBranches) {
            for (const pt of b.points) {
                if (pt.x < minX) minX = pt.x;
                if (pt.y < minY) minY = pt.y;
            }
        }
        assert(
            minY >= 0.28 * H,
            `${species} foreground minY (${
                minY.toFixed(1)
            }) must stay below 28% top band (${0.28 * H})`,
        );
        assert(
            minX >= 0.54 * W,
            `${species} foreground minX (${
                minX.toFixed(1)
            }) must stay in lower-right quadrant (>= ${0.54 * W})`,
        );

        if (species in ranges) {
            const [lo, hi] = ranges[species as keyof typeof ranges];
            const fgOrns = scene.ornaments.filter((o) => !o.ghost);
            assert(
                fgOrns.length >= lo && fgOrns.length <= hi,
                `${species} foreground ornament count (${fgOrns.length}) must stay within ${lo}..${hi}`,
            );
            const inkSubCount = fgOrns.filter(
                (o) => o.tint === "ink" || o.tint === "sub",
            ).length;
            const inkSubRatio = inkSubCount / Math.max(1, fgOrns.length);
            assert(
                inkSubRatio >= 0.30,
                `${species} ink+sub ratio (${
                    inkSubRatio.toFixed(2)
                }) must be >= 0.30 for ink-wash restraint`,
            );
        }
    }
});

Deno.test("coupled branch mechanics: upward torque propagation, 2D normal projection, tiered stiffness, and bounded settling", () => {
    const pal = rosePalette(false);

    // 1. Tiered spring params: thicker / iron-plum trunks have smaller maxPush and ambientWeight than slender twigs
    const plum = desktopScene("plum", "2026-11-28");
    const plumRoot = plum.branches.find((b) => !b.ghost && !b.parentRef);
    const plumTwig = plum.branches.find((b) =>
        !b.ghost && b.parentRef && b.widthStart < 1.8 * plum.scale
    );
    assert(plumRoot && plumTwig, "Expected plum iron trunk and slender twig");
    const rootParams = resolveBranchSpringParams(plumRoot, plum.scale);
    const twigParams = resolveBranchSpringParams(plumTwig, plum.scale);
    assert(
        rootParams.maxPush < twigParams.maxPush,
        `Expected iron-plum trunk maxPush (${rootParams.maxPush}) < twig (${twigParams.maxPush})`,
    );
    assert(
        rootParams.ambientWeight < twigParams.ambientWeight,
        `Expected iron-plum trunk ambientWeight (${rootParams.ambientWeight}) < twig (${twigParams.ambientWeight})`,
    );

    // 2. Sweeping a child twig propagates attenuated velocity/push up parentRef chain (including 4-level plum)
    for (const species of ["ginkgo", "maple", "plum", "eucalyptus"] as const) {
        const scene = desktopScene(species, "2026-11-28");
        const child = scene.branches.find((b) => !b.ghost && b.parentRef);
        assert(child && child.parentRef, `${species}: expected child branch`);
        const parent = child.parentRef.branch;
        const probe = child.points[Math.floor((child.points.length - 1) * 0.8)];
        const rt = createBotanicalRuntimeState();
        const { ctx } = createMockCanvasContext();
        const sweepPointer = {
            x: probe.x,
            y: probe.y,
            vx: 320,
            vy: -180,
            lastT: 100,
            lastRustleSpawn: 999,
        };
        for (let f = 1; f <= 4; f++) {
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene,
                    palette: pal,
                    timeSec: 10 + f * 0.016,
                    dt: 0.016,
                    reducedMotion: false,
                    pointer: { ...sweepPointer },
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: rt,
                }),
            );
        }
        const childMag = Math.abs(child.tipPush ?? 0) +
            Math.abs(child.tipVel ?? 0);
        const parentMag = Math.abs(parent.tipPush ?? 0) +
            Math.abs(parent.tipVel ?? 0);
        assert(
            childMag > 0.005,
            `${species}: expected child branch to respond to pointer sweep, got ${childMag}`,
        );
        assert(
            parentMag > 0.001,
            `${species}: expected parent branch to receive coupled torque, got ${parentMag}`,
        );
        assert(
            Math.abs(parent.tipPush ?? 0) <= Math.abs(child.tipPush ?? 0) + 0.05,
            `${species}: expected parent push (${parent.tipPush}) to stay attenuated vs child (${child.tipPush})`,
        );
    }

    // 3. Pure vertical pointer sweep (vx = 0, vy != 0) near a branch produces non-zero push
    const ginkgo = desktopScene("ginkgo", "2026-11-28");
    const targetSub = ginkgo.branches.find((b) => !b.ghost && b.parentRef);
    assert(targetSub);
    const midPt = targetSub.points[Math.floor(targetSub.points.length * 0.5)];
    const vertRt = createBotanicalRuntimeState();
    const { ctx: vertCtx } = createMockCanvasContext();
    for (let f = 1; f <= 4; f++) {
        renderBotanicalFrame(
            makeFrameArgs({
                ctx: vertCtx,
                scene: ginkgo,
                palette: pal,
                timeSec: 10 + f * 0.016,
                dt: 0.016,
                reducedMotion: false,
                pointer: {
                    x: midPt.x,
                    y: midPt.y,
                    vx: 0,
                    vy: 280,
                    lastT: 100,
                    lastRustleSpawn: 999,
                },
                lastDriftSpawn: 999,
                frameSeq: f,
                runtime: vertRt,
            }),
        );
    }
    assert(
        Math.abs(targetSub.tipPush ?? 0) > 0.001 ||
            Math.abs(targetSub.tipVel ?? 0) > 0.002,
        `Expected pure vertical sweep to move branch, got push=${targetSub.tipPush} vel=${targetSub.tipVel}`,
    );

    // 4. Dense fern pinnae sweep stays bounded within maxPush and settles cleanly to 0
    const fern = desktopScene("fern", "2026-07-10");
    const heroFrond = fern.branches.find((b) => !b.ghost && b.points.length >= 40);
    assert(heroFrond);
    const frondMid = heroFrond.points[Math.floor(heroFrond.points.length * 0.65)];
    const fernRt = createBotanicalRuntimeState();
    const { ctx: fernCtx } = createMockCanvasContext();
    const fernParams = resolveBranchSpringParams(heroFrond, fern.scale);
    for (let f = 1; f <= 10; f++) {
        renderBotanicalFrame(
            makeFrameArgs({
                ctx: fernCtx,
                scene: fern,
                palette: pal,
                timeSec: 10 + f * 0.016,
                dt: 0.016,
                reducedMotion: false,
                pointer: {
                    x: frondMid.x,
                    y: frondMid.y,
                    vx: 600,
                    vy: -400,
                    lastT: 100,
                    lastRustleSpawn: 999,
                },
                lastDriftSpawn: 999,
                frameSeq: f,
                runtime: fernRt,
            }),
        );
        assert(
            Math.abs(heroFrond.tipPush ?? 0) <= fernParams.maxPush + 1e-6,
            `Fern tipPush ${heroFrond.tipPush} exceeded maxPush ${fernParams.maxPush}`,
        );
    }
    for (let f = 11; f <= 160; f++) {
        renderBotanicalFrame(
            makeFrameArgs({
                ctx: fernCtx,
                scene: fern,
                palette: pal,
                timeSec: 10.2 + f * 0.05,
                dt: 0.05,
                reducedMotion: false,
                pointer: IDLE_POINTER,
                lastDriftSpawn: 999,
                frameSeq: f,
                runtime: fernRt,
            }),
        );
    }
    for (const b of fern.branches) {
        assertEquals(b.tipPush ?? 0, 0, "Fern branch tipPush must settle to 0");
        assertEquals(b.tipVel ?? 0, 0, "Fern branch tipVel must settle to 0");
    }
});

Deno.test("ambient motion (1+2+3+4) & dual-tier scheduling: micro-sway, single ambient drifter, dust motes, and focus/dormant gates", () => {
    // 1. Dual-tier ambient gate
    assertEquals(
        isBotanicalAmbientEnabled({
            rawProgress: 1,
            reducedMotion: false,
            embedded: false,
            dormant: false,
            searchFocused: false,
            pageHidden: false,
        }),
        true,
    );
    for (
        const disabled of [
            { rawProgress: 0.5, reducedMotion: false, embedded: false },
            { rawProgress: 1, reducedMotion: true, embedded: false },
            { rawProgress: 1, reducedMotion: false, embedded: true },
            { rawProgress: 1, reducedMotion: false, embedded: false, dormant: true },
            {
                rawProgress: 1,
                reducedMotion: false,
                embedded: false,
                searchFocused: true,
            },
            {
                rawProgress: 1,
                reducedMotion: false,
                embedded: false,
                pageHidden: true,
            },
        ]
    ) {
        assertEquals(isBotanicalAmbientEnabled(disabled), false);
    }

    // 2. Continuous ambient micro-sway driven by ambientSimSec (no teleport, << gust, 0 under reducedMotion)
    const pal = rosePalette(false);
    const ginkgo = desktopScene("ginkgo", "2026-10-25");
    const twig = ginkgo.branches.find((b) => !b.ghost && b.parentRef);
    assert(twig);
    const rt = createBotanicalRuntimeState();
    rt.nextGustSec = 999;
    rt.nextRoamSec = 999;
    const { ctx } = createMockCanvasContext();
    renderBotanicalFrame(
        makeFrameArgs({
            ctx,
            scene: ginkgo,
            palette: pal,
            timeSec: 10,
            dt: 0.05,
            reducedMotion: false,
            lastDriftSpawn: 999,
            frameSeq: 1,
            runtime: rt,
        }),
    );
    const simBefore = rt.ambientSimSec;
    const tipA = twig.worldCache?.[twig.points.length - 1];
    assert(tipA);
    const ax = tipA.x;
    const ay = tipA.y;
    renderBotanicalFrame(
        makeFrameArgs({
            ctx,
            scene: ginkgo,
            palette: pal,
            timeSec: 35,
            dt: 0.05,
            reducedMotion: false,
            lastDriftSpawn: 999,
            frameSeq: 2,
            runtime: rt,
        }),
    );
    assert(
        Math.abs(rt.ambientSimSec - (simBefore + 0.05)) < 1e-6,
        "ambientSimSec must advance strictly by dt, not wall-clock delta",
    );
    // Advance ambient clock ~2.2s so micro-sway clearly moves tip without any gust
    for (let f = 3; f <= 46; f++) {
        renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: ginkgo,
                palette: pal,
                timeSec: 35 + f * 0.05,
                dt: 0.05,
                reducedMotion: false,
                lastDriftSpawn: 999,
                frameSeq: f,
                runtime: rt,
            }),
        );
    }
    const tipB = twig.worldCache?.[twig.points.length - 1];
    assert(tipB);
    const ambientDisp = Math.hypot(tipB.x - ax, tipB.y - ay);
    assert(
        ambientDisp >= 0.25 && ambientDisp <= 4.5,
        `Expected visibly perceptible ambient micro-sway displacement (0.25..4.5px), got ${ambientDisp}`,
    );

    // 3. Ambient single-drifter relay: <= 1 ambient drifter, lower maxAlpha, does not force isBotanicalSceneActive, fades before central search zone
    const drifters: DrifterList = [];
    const driftRt = createBotanicalRuntimeState();
    driftRt.nextGustSec = 999;
    let lastSpawn = 0;
    for (let f = 1; f <= 15; f++) {
        lastSpawn = renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: ginkgo,
                palette: pal,
                timeSec: 10 + f * 0.5,
                dt: 0.05,
                reducedMotion: false,
                drifters,
                lastDriftSpawn: lastSpawn,
                frameSeq: f,
                runtime: driftRt,
            }),
        );
    }
    const ambientDrifters = drifters.filter((d) => d.ambient);
    assertEquals(
        ambientDrifters.length,
        1,
        `Expected at most 1 ambient drifter in steady state, got ${ambientDrifters.length}`,
    );
    assert(
        (ambientDrifters[0].maxAlpha ?? 0.8) < 0.6,
        `Expected ambient drifter maxAlpha < 0.6, got ${ambientDrifters[0].maxAlpha}`,
    );
    assertEquals(
        isSceneActive(driftRt, ginkgo, 17.5, drifters),
        false,
        "Ambient-only drifter must not force 60fps isBotanicalSceneActive",
    );
    // Crossing into central search zone (x < 0.62 * 1440 = 892.8) must cull the right-side ambient drifter
    ambientDrifters[0].x = 800;
    renderBotanicalFrame(
        makeFrameArgs({
            ctx,
            scene: ginkgo,
            palette: pal,
            timeSec: 18,
            dt: 0.05,
            reducedMotion: false,
            drifters,
            lastDriftSpawn: 999,
            frameSeq: 99,
            runtime: driftRt,
        }),
    );
    assertEquals(
        drifters.filter((d) => d.ambient).length,
        0,
        "Ambient drifter entering central search zone must fade out & cull",
    );
});

Deno.test("phase 2 refinement: real pixel trunk/sibling displacement, 2D directional consistency, focus fadeout, relay gap, mobile survival, and spotless light/dark background", () => {
    const pal = rosePalette(false);

    // 1. evalBranchBendBasis returns unit vector aligned with computeBranchWorldPoints bend direction
    for (const ang of [-2.4, -0.8, 0, 0.7, 2.1]) {
        const { bx, by } = evalBranchBendBasis(ang);
        assert(
            Math.abs(Math.hypot(bx, by) - 1) < 1e-6,
            `Expected unit bend basis for angle=${ang}`,
        );
    }

    // 2. Real world-pixel displacement: brushing a child sub-branch visibly moves trunk (>=0.8px) & untouched sibling (>=0.4px), child > trunk
    for (const species of ["ginkgo", "maple"] as const) {
        const scene = desktopScene(species, "2026-10-25");
        const main = scene.branches.find((b) => !b.ghost && !b.parentRef);
        const children = scene.branches.filter((b) =>
            !b.ghost && b.parentRef?.branch === main
        );
        assert(main && children.length >= 2, `${species}: expected main + >=2 child branches`);
        const brushed = children[children.length - 1];
        const sibling = children[0];
        const rt = createBotanicalRuntimeState();
        rt.nextGustSec = 999;
        const { ctx } = createMockCanvasContext();

        // Establish static baseline (reducedMotion=true)
        renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene,
                palette: pal,
                timeSec: 10,
                dt: 0.016,
                reducedMotion: true,
                lastDriftSpawn: 999,
                frameSeq: 1,
                runtime: rt,
            }),
        );
        const baseMain = { ...main.worldCache![main.points.length - 1] };
        const baseChild = { ...brushed.worldCache![brushed.points.length - 1] };
        const baseSib = { ...sibling.worldCache![sibling.points.length - 1] };

        const probe = brushed.points[Math.floor((brushed.points.length - 1) * 0.78)];
        const { bx, by } = evalBranchBendBasis(probe.angle);
        const sweepVx = bx * 400;
        const sweepVy = by * 400;

        let maxMainDisp = 0;
        let maxChildDisp = 0;
        let maxSibDisp = 0;
        for (let f = 2; f <= 15; f++) {
            const sweeping = f <= 7;
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene,
                    palette: pal,
                    timeSec: 10 + f * 0.016,
                    dt: 0.016,
                    reducedMotion: false,
                    pointer: sweeping
                        ? {
                            x: probe.x,
                            y: probe.y,
                            vx: sweepVx,
                            vy: sweepVy,
                            lastT: 100,
                            lastRustleSpawn: 999,
                        }
                        : IDLE_POINTER,
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: rt,
                }),
            );
            const mTip = main.worldCache![main.points.length - 1];
            const cTip = brushed.worldCache![brushed.points.length - 1];
            const sTip = sibling.worldCache![sibling.points.length - 1];
            maxMainDisp = Math.max(
                maxMainDisp,
                Math.hypot(mTip.x - baseMain.x, mTip.y - baseMain.y),
            );
            maxChildDisp = Math.max(
                maxChildDisp,
                Math.hypot(cTip.x - baseChild.x, cTip.y - baseChild.y),
            );
            maxSibDisp = Math.max(
                maxSibDisp,
                Math.hypot(sTip.x - baseSib.x, sTip.y - baseSib.y),
            );
        }
        assert(
            maxMainDisp >= 0.8 && maxMainDisp <= 6.0,
            `${species}: expected perceptible main trunk disp (0.8..6.0px), got ${maxMainDisp.toFixed(3)}px`,
        );
        assert(
            maxChildDisp > maxMainDisp,
            `${species}: expected brushed child disp (${maxChildDisp.toFixed(3)}px) > main (${maxMainDisp.toFixed(3)}px)`,
        );
        assert(
            maxSibDisp >= 0.4,
            `${species}: expected sympathetic sibling disp >= 0.4px, got ${maxSibDisp.toFixed(3)}px`,
        );
    }

    // 3. Plum 4-level trunk propagation: brushing a slender twig moves seg2 >= 0.3px while staying < twig
    {
        const plum = desktopScene("plum", "2026-11-28");
        const seg1 = plum.branches.find((b) => !b.ghost && !b.parentRef);
        const seg2 = plum.branches.find((b) => !b.ghost && b.parentRef?.branch === seg1);
        const twig = plum.branches.find((b) =>
            !b.ghost && b.parentRef && b.widthStart < 1.8 * plum.scale &&
            (b.points[b.points.length - 1]?.localFlex ?? 0) >= 0.45
        );
        assert(seg1 && seg2 && twig, "Expected plum seg1, seg2, and slender twig");
        const rt = createBotanicalRuntimeState();
        rt.nextGustSec = 999;
        const { ctx } = createMockCanvasContext();
        renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: plum,
                palette: pal,
                timeSec: 10,
                dt: 0.016,
                reducedMotion: true,
                lastDriftSpawn: 999,
                frameSeq: 1,
                runtime: rt,
            }),
        );
        const baseSeg2 = { ...seg2.worldCache![seg2.points.length - 1] };
        const baseTwig = { ...twig.worldCache![twig.points.length - 1] };
        const probe = twig.points[Math.floor((twig.points.length - 1) * 0.75)];
        const { bx, by } = evalBranchBendBasis(probe.angle);
        let maxSeg2 = 0;
        let maxTwig = 0;
        for (let f = 2; f <= 15; f++) {
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: plum,
                    palette: pal,
                    timeSec: 10 + f * 0.016,
                    dt: 0.016,
                    reducedMotion: false,
                    pointer: f <= 7
                        ? {
                            x: probe.x,
                            y: probe.y,
                            vx: bx * 420,
                            vy: by * 420,
                            lastT: 100,
                            lastRustleSpawn: 999,
                        }
                        : IDLE_POINTER,
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: rt,
                }),
            );
            const p2 = seg2.worldCache![seg2.points.length - 1];
            const pt = twig.worldCache![twig.points.length - 1];
            maxSeg2 = Math.max(maxSeg2, Math.hypot(p2.x - baseSeg2.x, p2.y - baseSeg2.y));
            maxTwig = Math.max(maxTwig, Math.hypot(pt.x - baseTwig.x, pt.y - baseTwig.y));
        }
        assert(
            maxSeg2 >= 0.3 && maxTwig > maxSeg2,
            `Plum: expected seg2 disp (${maxSeg2.toFixed(3)}px) >= 0.3px and < twig (${maxTwig.toFixed(3)}px)`,
        );
    }

    // 4. 2D directional consistency on paired-leaf fern and left/right ginkgo
    for (
        const [species, side] of [
            ["fern", "right"],
            ["ginkgo", "right"],
            ["ginkgo", "left"],
        ] as const
    ) {
        const scene = desktopScene(species, "2026-10-25", { sceneSide: side });
        const branch = scene.branches.find((b) =>
            !b.ghost && (species === "fern" ? b.points.length >= 40 : Boolean(b.parentRef))
        );
        assert(branch);
        const rt = createBotanicalRuntimeState();
        rt.nextGustSec = 999;
        const { ctx } = createMockCanvasContext();
        renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene,
                palette: pal,
                timeSec: 10,
                dt: 0.016,
                reducedMotion: true,
                lastDriftSpawn: 999,
                frameSeq: 1,
                runtime: rt,
                sceneSide: side,
            }),
        );
        const baseTip = { ...branch.worldCache![branch.points.length - 1] };
        const probe = branch.points[Math.floor((branch.points.length - 1) * 0.72)];
        const { bx, by } = evalBranchBendBasis(probe.angle);
        const vx = bx * 400;
        const vy = by * 400;
        for (let f = 2; f <= 8; f++) {
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene,
                    palette: pal,
                    timeSec: 10 + f * 0.016,
                    dt: 0.016,
                    reducedMotion: false,
                    pointer: {
                        x: probe.x,
                        y: probe.y,
                        vx,
                        vy,
                        lastT: 100,
                        lastRustleSpawn: 999,
                    },
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: rt,
                    sceneSide: side,
                }),
            );
        }
        const tip = branch.worldCache![branch.points.length - 1];
        const dot = (tip.x - baseTip.x) * vx + (tip.y - baseTip.y) * vy;
        assert(
            dot > 0,
            `${species} (${side}): expected branch to yield with pointer (dot > 0), got ${dot}`,
        );
    }

    // 5. Ghost branch ambientWeight restraint
    const ginkgo = desktopScene("ginkgo", "2026-10-25");
    const ghostBranch = ginkgo.branches.find((b) => b.ghost);
    const fgTwig = ginkgo.branches.find((b) =>
        !b.ghost && b.parentRef && b.widthStart < 2.0 * ginkgo.scale
    );
    assert(ghostBranch && fgTwig);
    assert(
        resolveBranchSpringParams(ghostBranch, ginkgo.scale).ambientWeight <
            resolveBranchSpringParams(fgTwig, ginkgo.scale).ambientWeight &&
            resolveBranchSpringParams(ghostBranch, ginkgo.scale).ambientWeight <= 0.5,
        "Ghost branch ambientWeight must stay <= 0.5 and quieter than foreground twigs",
    );

    // 6. Focus fadeout without mid-air freeze & true 3.5-5.5s relay breathing gap
    {
        const drifters: DrifterList = [];
        const rt = createBotanicalRuntimeState();
        rt.nextGustSec = 999;
        const { ctx } = createMockCanvasContext();
        let lastSpawn = 0;
        lastSpawn = renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: ginkgo,
                palette: pal,
                timeSec: 10,
                dt: 0.05,
                reducedMotion: false,
                drifters,
                lastDriftSpawn: lastSpawn,
                frameSeq: 1,
                runtime: rt,
            }),
        );
        assertEquals(drifters.filter((d) => d.ambient).length, 1);

        // Focus search input: existing ambient drifter must fade out smoothly within 1.2s
        let t = 10;
        for (let f = 2; f <= 26; f++) {
            t += 0.05;
            lastSpawn = renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: ginkgo,
                    palette: pal,
                    timeSec: t,
                    dt: 0.05,
                    reducedMotion: false,
                    searchFocused: true,
                    drifters,
                    lastDriftSpawn: lastSpawn,
                    frameSeq: f,
                    runtime: rt,
                }),
            );
        }
        assertEquals(
            drifters.length,
            0,
            "Ambient drifter must smoothly fade out & cull within 1.2s when searchFocused=true",
        );

        // Blur search input: must respect 1.8-3.2s breathing gap before spawning next ambient drifter
        const clearedAt = t;
        lastSpawn = renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: ginkgo,
                palette: pal,
                timeSec: clearedAt + 1.0,
                dt: 0.05,
                reducedMotion: false,
                searchFocused: false,
                drifters,
                lastDriftSpawn: lastSpawn,
                frameSeq: 40,
                runtime: rt,
            }),
        );
        assertEquals(
            drifters.length,
            0,
            "Must NOT spawn next ambient drifter only 1.0s after previous ended",
        );
        lastSpawn = renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: ginkgo,
                palette: pal,
                timeSec: clearedAt + 1.5,
                dt: 0.05,
                reducedMotion: false,
                searchFocused: false,
                drifters,
                lastDriftSpawn: lastSpawn,
                frameSeq: 41,
                runtime: rt,
            }),
        );
        assertEquals(
            drifters.length,
            0,
            "Must NOT spawn next ambient drifter only 1.5s after previous ended",
        );
        lastSpawn = renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: ginkgo,
                palette: pal,
                timeSec: clearedAt + 3.5,
                dt: 0.05,
                reducedMotion: false,
                searchFocused: false,
                drifters,
                lastDriftSpawn: lastSpawn,
                frameSeq: 42,
                runtime: rt,
            }),
        );
        assertEquals(
            drifters.filter((d) => d.ambient).length,
            1,
            "Must spawn next ambient drifter after 3.5s breathing gap",
        );
    }

    // 7. Mobile (390x844) ambient drifter survival (not culled by desktop 0.62 horizontal cutoff)
    {
        const mobileGinkgo = generateBotanicalScene(
            MODULES.ginkgo,
            390,
            844,
            "2026-10-25",
            false,
        );
        const drifters: DrifterList = [];
        const rt = createBotanicalRuntimeState();
        rt.nextGustSec = 999;
        const { ctx } = createMockCanvasContext();
        let lastSpawn = 0;
        for (let f = 1; f <= 10; f++) {
            lastSpawn = renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: mobileGinkgo,
                    width: 390,
                    height: 844,
                    palette: pal,
                    timeSec: 10 + f * 0.05,
                    dt: 0.05,
                    reducedMotion: false,
                    drifters,
                    lastDriftSpawn: lastSpawn,
                    frameSeq: f,
                    runtime: rt,
                }),
            );
        }
        assertEquals(
            drifters.filter((d) => d.ambient).length,
            1,
            "Mobile (390x844) ambient drifter must survive and not be killed by desktop 0.62 cutoff",
        );
    }

    // 8. Spotless static-speck removal & restrained light-shaft veil on stripped scene
    {
        assertEquals("ambientMotes" in ginkgo, false);
        assertEquals("fgSpeckBranches" in ginkgo, false);
        const strippedScene: BotanicalScene = {
            ...ginkgo,
            branches: [],
            ornaments: [],
            rocks: [],
            visitorAnchor: null,
            rewardAnchor: null,
        };
        const captureFills = (
            isDark: boolean,
            opts?: { solidSurface?: boolean; reducedMotion?: boolean },
        ) => {
            const fills: string[] = [];
            const mock = createMockCanvasContext();
            const rawCtx = mock.ctx as unknown as {
                fillStyle: string;
                fill: () => void;
            };
            const origFill = rawCtx.fill;
            rawCtx.fill = () => {
                fills.push(String(rawCtx.fillStyle));
                origFill();
            };
            const rt = createBotanicalRuntimeState();
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx: mock.ctx,
                    scene: strippedScene,
                    palette: rosePalette(isDark, false, 12, "ginkgo", {
                        solidSurface: opts?.solidSurface ?? false,
                    }),
                    timeSec: 10,
                    dt: 0.05,
                    reducedMotion: opts?.reducedMotion ?? true,
                    lastDriftSpawn: 999,
                    frameSeq: 1,
                    runtime: rt,
                }),
            );
            return { fills, motes: rt.lightMotes.length };
        };
        const lightStatic = captureFills(false, { reducedMotion: true });
        const darkStatic = captureFills(true, { reducedMotion: true });
        assertEquals(
            lightStatic.fills.length,
            4,
            "Light mode reducedMotion stripped scene must emit 3 atmospheric washes + 1 diagonal light-shaft veil (0 static specks/motes)",
        );
        assertEquals(lightStatic.motes, 0);
        assertEquals(
            darkStatic.fills.length,
            4,
            "Dark mode reducedMotion stripped scene must emit 3 atmospheric washes + 1 diagonal light-shaft veil (0 static specks/motes)",
        );
        assertEquals(darkStatic.motes, 0);
        const solidLight = captureFills(false, {
            solidSurface: true,
            reducedMotion: false,
        });
        assertEquals(solidLight.fills.length, 0);
        assertEquals(solidLight.motes, 0);
    }
});

Deno.test("micro-story director: multi-perch roam, landing impulse, dew-touch, silk spark, reward-visit, and diurnal rest", () => {
    const lightPal = rosePalette(false);
    const darkPal = rosePalette(true);

    // 1. All 4 flying species expose >= 2 curated perch slots on desktop, and ginkgo perches mirror on left
    for (const species of ["plum", "maple", "ginkgo", "fern"] as const) {
        const scene = desktopScene(species, "2026-10-25");
        assert(
            scene.visitorAnchor &&
                scene.visitorAnchor.kind !== "dew-or-firefly" &&
                scene.visitorAnchor.perches &&
                scene.visitorAnchor.perches.length >= 2,
            `${species}: expected >=2 perch slots on desktop`,
        );
    }
    const rightGinkgo = desktopScene("ginkgo", "2026-10-25");
    const leftGinkgo = desktopScene("ginkgo", "2026-10-25", {
        sceneSide: "left",
    });
    if (
        rightGinkgo.visitorAnchor?.kind === "butterfly" &&
        leftGinkgo.visitorAnchor?.kind === "butterfly" &&
        rightGinkgo.visitorAnchor.perches &&
        leftGinkgo.visitorAnchor.perches
    ) {
        assertEquals(
            leftGinkgo.visitorAnchor.perches[0].angleOffset,
            -(rightGinkgo.visitorAnchor.perches[0].angleOffset ?? 0),
        );
    }

    // 2. Plum hop + landing branch impulse + snow burst (winter) / petal shed (non-snow)
    for (const [dateKey, expectSnow] of [["2026-12-22", true], ["2026-04-06", false]] as const) {
        const plum = desktopScene("plum", dateKey);
        const rt = createBotanicalRuntimeState();
        rt.nextGustSec = 999;
        rt.nextRoamSec = 10.5;
        const drifters: DrifterList = [];
        const { ctx } = createMockCanvasContext();
        let sawRoaming = false;
        for (let f = 1; f <= 35; f++) {
            const t = 10.4 + f * 0.05;
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: plum,
                    palette: lightPal,
                    timeSec: t,
                    dt: 0.05,
                    reducedMotion: false,
                    drifters,
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: rt,
                }),
            );
            if (rt.visitorMode === "roaming") {
                sawRoaming = true;
                assertEquals(
                    isSceneActive(rt, plum, t, drifters),
                    true,
                    "Roaming visitor must elevate scene to 60fps active",
                );
            }
        }
        assert(sawRoaming, `plum (${dateKey}): expected autonomous hop roam`);
        assertEquals(rt.visitorMode, "perched", `plum (${dateKey}): expected hop to land back to perched`);
        assert(rt.visitorPerchIdx !== 0, `plum (${dateKey}): expected sparrow to hop to another perch slot`);
        assert(
            plum.branches.some((b) => Math.abs(b.tipVel ?? 0) > 0.01 || Math.abs(b.tipPush ?? 0) > 0.005),
            `plum (${dateKey}): expected landing impulse on branch`,
        );
        if (expectSnow) {
            assert(
                rt.plumSnowBurstStartSec > 10,
                "Winter plum landing must trigger snow-dust burst",
            );
        } else {
            assert(
                drifters.length >= 1,
                "Non-snow plum landing must shed a gentle ambient petal",
            );
        }
    }

    // 3. Fern dew-touch story: damselfly swoops to ripe dewdrop and triggers falling mid-flight
    {
        const fern = desktopScene("fern", "2026-07-10");
        const rt = createBotanicalRuntimeState();
        rt.nextGustSec = 999;
        rt.dewState = "hanging";
        rt.dewStateStartSec = 1.0;
        rt.nextRoamSec = 10.5;
        const { ctx } = createMockCanvasContext();
        let sawDewTouch = false;
        let dewTriggered = false;
        for (let f = 1; f <= 55; f++) {
            const t = 10.4 + f * 0.05;
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: fern,
                    palette: lightPal,
                    timeSec: t,
                    dt: 0.05,
                    reducedMotion: false,
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: rt,
                }),
            );
            if (rt.visitorMode === "roaming" && rt.roamKind === "dew-touch") {
                sawDewTouch = true;
            }
            const dewNow: string = rt.dewState;
            if (dewNow === "falling" || dewNow === "ripple") {
                dewTriggered = true;
            }
        }
        assert(sawDewTouch, "Fern damselfly must start dew-touch roam when dew is ripe");
        assert(dewTriggered, "Fern dew-touch must trigger dewdrop falling mid-flight");
    }

    // 4. Ginkgo diurnal rest: butterfly roams in light mode, rests quietly in dark mode
    {
        const ginkgoLight = desktopScene("ginkgo", "2026-10-25");
        const rtL = createBotanicalRuntimeState();
        rtL.nextGustSec = 999;
        rtL.nextRoamSec = 10.5;
        const { ctx } = createMockCanvasContext();
        let sawLightRoam = false;
        for (let f = 1; f <= 50; f++) {
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: ginkgoLight,
                    palette: lightPal,
                    timeSec: 10.4 + f * 0.05,
                    dt: 0.05,
                    reducedMotion: false,
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: rtL,
                }),
            );
            if (rtL.visitorMode === "roaming") sawLightRoam = true;
        }
        assert(sawLightRoam, "Ginkgo butterfly must roam between leaves in light mode");

        const ginkgoDark = desktopScene("ginkgo", "2026-10-25");
        const rtD = createBotanicalRuntimeState();
        rtD.nextGustSec = 999;
        rtD.nextRoamSec = 10.5;
        for (let f = 1; f <= 30; f++) {
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: ginkgoDark,
                    palette: darkPal,
                    timeSec: 10.4 + f * 0.05,
                    dt: 0.05,
                    reducedMotion: false,
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: rtD,
                }),
            );
            assertEquals(
                rtD.visitorMode,
                "perched",
                "Ginkgo butterfly must rest quietly in dark mode (昼蝶夜萤)",
            );
        }
    }

    // 5. Eucalyptus silk-thread shimmer + gust dew shake
    {
        const euc = desktopScene("eucalyptus", "2026-07-10");
        const rt = createBotanicalRuntimeState();
        rt.dewState = "hanging";
        rt.dewStateStartSec = 2.0;
        triggerBotanicalGust(rt, 10.0, 0.95, 4.0);
        const { ctx } = createMockCanvasContext();
        renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: euc,
                palette: lightPal,
                timeSec: 11.1,
                dt: 0.05,
                reducedMotion: false,
                lastDriftSpawn: 999,
                frameSeq: 1,
                runtime: rt,
            }),
        );
        assert(
            rt.silkSparkStartSec > 10,
            "Strong gust on eucalyptus must trigger silk-thread shimmer",
        );
        assertEquals(
            rt.dewState,
            "falling",
            "Strong gust on eucalyptus with ripe dew must shake dewdrop loose",
        );
    }

    // 6. Reward-visit resonance on tasks-cleared
    for (const species of ["plum", "maple", "ginkgo", "fern"] as const) {
        const scene = desktopScene(species, "2026-10-25");
        const rt = createBotanicalRuntimeState();
        triggerBotanicalResonance(rt, "tasks-cleared", 12, scene, [], 1, 1, {
            isDark: false,
        });
        assertEquals(
            rt.visitorMode,
            "roaming",
            `${species}: tasks-cleared must launch reward-visit roam`,
        );
        assertEquals(rt.roamKind, "reward-visit");
    }

    // 7. Focus suppression: searchFocused=true must block autonomous roaming
    {
        const maple = desktopScene("maple", "2026-10-25");
        const rt = createBotanicalRuntimeState();
        rt.nextGustSec = 999;
        rt.nextRoamSec = 10.5;
        const { ctx } = createMockCanvasContext();
        for (let f = 1; f <= 15; f++) {
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: maple,
                    palette: lightPal,
                    timeSec: 10.4 + f * 0.05,
                    dt: 0.05,
                    reducedMotion: false,
                    searchFocused: true,
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: rt,
                }),
            );
            assertEquals(
                rt.visitorMode,
                "perched",
                "searchFocused=true must suppress autonomous roaming",
            );
        }
    }
});

Deno.test("Mobile vertical-scroll composition: unified 768px breakpoint, small/landscape viewports, and portrait embedded preview", () => {
    // 1. Unified 768px breakpoint & short landscape detection
    assertEquals(isCompactBotanicalViewport(740, 844, false), true);
    assertEquals(isCompactBotanicalViewport(767, 844, false), true);
    assertEquals(isCompactBotanicalViewport(768, 844, false), false);
    assertEquals(isCompactBotanicalViewport(844, 390, false), true);
    assertEquals(isCompactBotanicalViewport(200, 433, true), true);
    assertEquals(isCompactBotanicalViewport(440, 247.5, true), false);

    // 2. Portrait 9:19.5 embedded preview maps to 390px mobile coordinate space and uses vertical-scroll geometry
    const mobilePreview = resolveBotanicalViewport(200, 433, true);
    assertEquals(mobilePreview.sceneWidth, 390);
    assertEquals(mobilePreview.sceneHeight, Math.round(390 * (433 / 200)));
    assert(Math.abs(mobilePreview.renderScale - 200 / 390) < 1e-6);
    for (const species of SPECIES) {
        const previewScene = generateBotanicalScene(
            MODULES[species],
            mobilePreview.sceneWidth,
            mobilePreview.sceneHeight,
            "2026-11-22",
            true,
        );
        const fg = previewScene.branches.filter((b) => !b.ghost);
        assert(fg.length >= 2);
        for (const b of fg) {
            for (const p of b.points) {
                assert(
                    p.y <= mobilePreview.sceneHeight * 0.40,
                    `${species}: portrait preview branch escaped upper zone at y=${p.y}`,
                );
            }
        }
    }

    // 3. 740x844 (former 720-767 gap) uses portrait compact composition
    for (const species of SPECIES) {
        const s740 = generateBotanicalScene(
            MODULES[species],
            740,
            844,
            "2026-11-22",
            false,
        );
        for (const b of s740.branches) {
            for (const p of b.points) {
                assert(
                    p.y <= 844 * 0.40,
                    `${species}: 740x844 branch should render in upper scroll zone, got y=${p.y}`,
                );
            }
        }
    }

    // 4. Small phone (375x667) satisfies upper L-interlock for all 5 species
    for (const species of SPECIES) {
        const s375 = generateBotanicalScene(
            MODULES[species],
            375,
            667,
            "2026-11-22",
            false,
        );
        for (const b of s375.branches) {
            for (const p of b.points) {
                assert(
                    p.x >= 32,
                    `${species}: 375x667 branch clipped left at x=${p.x}`,
                );
                assert(
                    p.y >= 56 && p.y <= 667 * 0.40,
                    `${species}: 375x667 branch escaped upper canopy at y=${p.y}`,
                );
                if (p.x < 375 * 0.45) {
                    assert(
                        p.y >= 667 * 0.24,
                        `${species}: 375x667 branch intruded into top-left date block at (${p.x}, ${p.y})`,
                    );
                }
            }
        }
    }

    // 5. Phone landscape (844x390) converges into right-side compact composition without hitting center search
    for (const species of SPECIES) {
        const sLand = generateBotanicalScene(
            MODULES[species],
            844,
            390,
            "2026-11-22",
            false,
        );
        assert(
            sLand.scale <= 0.58,
            `${species}: 844x390 landscape should clamp scale <= 0.58, got ${sLand.scale}`,
        );
        for (const b of sLand.branches) {
            for (const p of b.points) {
                assert(
                    p.x >= 500,
                    `${species}: 844x390 landscape branch intruded into center search at x=${p.x}`,
                );
            }
        }
    }
});

Deno.test("compact overPhoto gongbi threshold and no destination-out compositing", () => {
    const mobilePlum = generateBotanicalScene(
        MODULES.plum,
        390,
        844,
        "2026-01-20",
        false,
    );
    const lightPal = buildBotanicalPalette(
        false,
        "#e11d48",
        "#1f2328",
        false,
        10,
        "plum",
    );

    const ops: string[] = [];
    const { ctx } = createMockCanvasContext();
    const rawCtx = ctx as unknown as Record<string, unknown>;
    let currentOp = "source-over";
    Object.defineProperty(rawCtx, "globalCompositeOperation", {
        get: () => currentOp,
        set: (v: string) => {
            currentOp = v;
            ops.push(v);
        },
        configurable: true,
    });
    renderBotanicalFrame(
        makeFrameArgs({
            ctx,
            scene: mobilePlum,
            width: 390,
            height: 844,
            palette: lightPal,
            rawProgress: 1,
            reducedMotion: true,
        }),
    );
    assert(
        !ops.includes("destination-out"),
        "renderBotanicalFrame must not invoke destination-out compositing",
    );

    // Compact overPhoto threshold: spread=0.13 switches to gongbi-line on compact, silk-wash on desktop
    const bands = {
        left: { lightness: 0.5, spread: 0.13 },
        right: { lightness: 0.5, spread: 0.13 },
    };
    const compactAdapt = resolveBotanicalBackdropAdaptation({
        overPhoto: true,
        scheme: "light",
        sceneSide: "right",
        backdropBands: bands,
        compact: true,
    });
    const desktopAdapt = resolveBotanicalBackdropAdaptation({
        overPhoto: true,
        scheme: "light",
        sceneSide: "right",
        backdropBands: bands,
        compact: false,
    });
    assertEquals(compactAdapt.photoStyle, "gongbi-line");
    assertEquals(desktopAdapt.photoStyle, "silk-wash");
});

Deno.test("Plan C touch interaction: triggerBotanicalTap handles dew, graceful visitor roam, branch sway, open breeze, and reducedMotion", () => {
    // 1. Dewdrop hit (eucalyptus in light mode)
    {
        const euc = generateBotanicalScene(
            MODULES.eucalyptus,
            390,
            844,
            "2026-06-15",
            false,
        );
        const rt = createBotanicalRuntimeState();
        assert(euc.visitorAnchor?.kind === "dew-or-firefly");
        const base = euc.visitorAnchor.branch.points[euc.visitorAnchor.idx];
        const res = triggerBotanicalTap({
            x: base.x + euc.visitorAnchor.tipOffsetX,
            y: base.y + euc.visitorAnchor.tipOffsetY,
            timeSec: 10,
            scene: euc,
            runtime: rt,
            drifters: [],
            windCalm: 1,
            frameSeq: 1,
            width: 390,
            isDark: false,
            reducedMotion: false,
        });
        assertEquals(res.kind, "dew");
        assertEquals(rt.dewState, "falling");
    }

    // 2. Perched visitor hit -> graceful roam (NOT departing/fleeing)
    {
        const plum = generateBotanicalScene(
            MODULES.plum,
            390,
            844,
            "2026-01-20",
            false,
        );
        const rt = createBotanicalRuntimeState();
        assert(plum.visitorAnchor?.kind === "sparrow");
        const perch = plum.visitorAnchor.perches?.[0] ?? plum.visitorAnchor;
        const pt = perch.branch.points[perch.idx];
        const res = triggerBotanicalTap({
            x: pt.x,
            y: pt.y,
            timeSec: 10,
            scene: plum,
            runtime: rt,
            drifters: [],
            windCalm: 1,
            frameSeq: 1,
            width: 390,
            isDark: false,
            reducedMotion: false,
        });
        assertEquals(res.kind, "visitor-roam");
        assertEquals(rt.visitorMode, "roaming");
    }

    // 3. Branch hit (upper portrait canopy branch far from visitor) -> sway + single drifter
    {
        const ginkgo = generateBotanicalScene(
            MODULES.ginkgo,
            390,
            844,
            "2026-11-22",
            false,
        );
        const rt = createBotanicalRuntimeState();
        const drifters: DrifterList = [];
        const mainBranch = ginkgo.branches.find((b) =>
            !b.ghost && !b.parentRef
        );
        assert(mainBranch, "expected mobile foreground ginkgo main branch");
        const tapPt = mainBranch.points[Math.floor(mainBranch.points.length * 0.2)];
        const res = triggerBotanicalTap({
            x: tapPt.x,
            y: tapPt.y,
            timeSec: 12,
            scene: ginkgo,
            runtime: rt,
            drifters,
            windCalm: 1,
            frameSeq: 2,
            width: 390,
            isDark: false,
            reducedMotion: false,
        });
        assertEquals(res.kind, "branch");
        assert(
            Math.abs(mainBranch.tipVel ?? 0) > 0,
            "tapping foreground branch should impart elastic tipVel",
        );
        assertEquals(drifters.length, 1);
    }

    // 4. Open negative space tap (lower-left calm area) -> soft passing breeze
    {
        const maple = generateBotanicalScene(
            MODULES.maple,
            390,
            844,
            "2026-10-25",
            false,
        );
        const rt = createBotanicalRuntimeState();
        const res = triggerBotanicalTap({
            x: 48,
            y: 620,
            timeSec: 15,
            scene: maple,
            runtime: rt,
            drifters: [],
            windCalm: 1,
            frameSeq: 3,
            width: 390,
            isDark: true,
            reducedMotion: false,
        });
        assertEquals(res.kind, "breeze");
        assert(rt.breezeImpulseStrength > 0);
        assertEquals(rt.fireflyBoostStartSec, 15);
    }

    // 5. reducedMotion: true -> no-op
    {
        const maple = generateBotanicalScene(
            MODULES.maple,
            390,
            844,
            "2026-10-25",
            false,
        );
        const rt = createBotanicalRuntimeState();
        const res = triggerBotanicalTap({
            x: 48,
            y: 620,
            timeSec: 15,
            scene: maple,
            runtime: rt,
            drifters: [],
            windCalm: 1,
            frameSeq: 3,
            width: 390,
            isDark: false,
            reducedMotion: true,
        });
        assertEquals(res.kind, "none");
        assertEquals(rt.breezeImpulseStrength, 0);
    }
});

Deno.test("Visitor kinematics: distance-aware durations, non-linear easing, bounded perches, and brisk departure", () => {
    // 1. Distance-aware durations stay within natural species ranges and increase with distance
    const sparrowShort = resolveVisitorRoamDuration("sparrow", 60, 1);
    const sparrowLong = resolveVisitorRoamDuration("sparrow", 160, 1);
    assert(sparrowShort >= 0.30 && sparrowShort <= 0.50);
    assert(sparrowLong > sparrowShort && sparrowLong <= 0.58);

    const butterflyShort = resolveVisitorRoamDuration("butterfly", 60, 1);
    const butterflyLong = resolveVisitorRoamDuration("butterfly", 180, 1);
    assert(butterflyShort >= 0.95 && butterflyLong > butterflyShort && butterflyLong <= 2.15);

    // 2. Non-linear easing profiles
    assert(
        evalVisitorRoamProgress("sparrow", 0.5) >= 0.70,
        "Sparrow easeOutQuad should cover >=70% of hop in first half",
    );
    assertEquals(
        evalVisitorRoamProgress("dragonfly", 0.48),
        evalVisitorRoamProgress("dragonfly", 0.54),
        "Dragonfly should briefly hover at midpoint",
    );

    // 3. Plum mobile perches stay on foreground branches with bounded hop distance
    const plum = generateBotanicalScene(
        MODULES.plum,
        390,
        844,
        "2026-01-20",
        false,
    );
    assert(plum.visitorAnchor?.kind === "sparrow");
    const perches = plum.visitorAnchor.perches ?? [];
    assert(perches.length >= 1);
    const p0 = perches[0].branch.points[perches[0].idx];
    for (const slot of perches) {
        assert(!slot.branch.ghost && !slot.branch.midground);
        const pt = slot.branch.points[slot.idx];
        assert(
            Math.hypot(pt.x - p0.x, pt.y - p0.y) <= 185 * plum.scale,
            "Plum sparrow perches must stay within natural hop range",
        );
    }

    // 4. Brisk sparrow departure covers >120px within 0.8s
    const rt = createBotanicalRuntimeState();
    rt.visitorMode = "departing";
    rt.visitorStateStartSec = 10;
    rt.visitorX = 280;
    rt.visitorY = 180;
    rt.visitorVx = -235;
    rt.visitorVy = -155;
    const pal = buildBotanicalPalette(false, "#e11d48", "#1f2328", false, 10, "plum");
    const { ctx } = createMockCanvasContext();
    for (let f = 1; f <= 16; f++) {
        renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: plum,
                width: 390,
                height: 844,
                palette: pal,
                timeSec: 10 + f * 0.05,
                dt: 0.05,
                reducedMotion: false,
                frameSeq: f,
                runtime: rt,
            }),
        );
    }
    const disp = Math.hypot(rt.visitorX - 280, rt.visitorY - 180);
    assert(
        disp > 120,
        `Expected brisk sparrow departure >120px in 0.8s, got ${disp.toFixed(1)}px`,
    );
});

Deno.test("Woody branch realism: internode angularity, continuation seam cleanliness, and tapered brushwork", () => {
    // 1. sampleWoodyBranch preserves internode angularity, nodal wFactor variation, and independent edge tooth
    const woody = sampleWoodyBranch(
        [
            { x: 400, y: 100 },
            { x: 300, y: 180 },
            { x: 205, y: 265 },
            { x: 100, y: 270 },
        ],
        {
            steps: 42,
            widthStart: 6.0,
            widthEnd: 0.7,
            t0: 0,
            t1: 0.5,
            forkNodes: [0.32, 0.62],
        },
        () => 0.42,
    );
    assert(woody.points.length >= 40);
    let minW = Infinity;
    let maxW = -Infinity;
    let diffEdgeCount = 0;
    let maxAngleJump = 0;
    for (let i = 0; i < woody.points.length; i++) {
        const pt = woody.points[i];
        assert(Number.isFinite(pt.x) && Number.isFinite(pt.y));
        const wf = pt.wFactor ?? 1;
        if (wf < minW) minW = wf;
        if (wf > maxW) maxW = wf;
        if (Math.abs((pt.edgeL ?? 0) - (pt.edgeR ?? 0)) > 0.05) {
            diffEdgeCount++;
        }
        if (i > 0) {
            const dA = Math.abs(pt.angle - woody.points[i - 1].angle);
            const wrapped = dA > Math.PI ? Math.PI * 2 - dA : dA;
            if (wrapped > maxAngleJump) maxAngleJump = wrapped;
        }
    }
    assert(
        maxW - minW >= 0.12,
        `Expected nodal wFactor modulation >= 0.12, got ${(maxW - minW).toFixed(3)}`,
    );
    assert(
        diffEdgeCount >= 20,
        `Expected independent left/right paper tooth, got ${diffEdgeCount}`,
    );
    assert(
        maxAngleJump >= 0.12,
        `Expected distinct woody elbow bend >= 0.12rad, got ${maxAngleJump.toFixed(3)}`,
    );

    // 2. Trunk continuation segments are marked isContinuation so weld-dot collars are suppressed
    const mobilePlum = generateBotanicalScene(
        MODULES.plum,
        390,
        844,
        "2026-01-20",
        false,
    );
    const plumContinuations = mobilePlum.branches.filter((b) =>
        b.isContinuation
    );
    assertEquals(
        plumContinuations.length,
        2,
        "Plum seg2 and seg3 must be marked isContinuation",
    );
    assertEquals(
        mobilePlum.branches.filter((b) => b.hasContinuation).length,
        2,
        "Plum seg1 and seg2 must be marked hasContinuation",
    );

    const mobileMaple = generateBotanicalScene(
        MODULES.maple,
        390,
        844,
        "2026-11-22",
        false,
    );
    assert(
        mobileMaple.branches.some((b) => b.isContinuation),
        "Mobile maple foreMain must be marked isContinuation",
    );
    assert(
        mobileMaple.branches.some((b) => b.hasContinuation),
        "Mobile maple main must be marked hasContinuation",
    );

    // 2b. Desktop PC ginkgo and maple trunks adopt woody-gnarl brushwork
    for (const sp of ["ginkgo", "maple"] as const) {
        const pc = desktopScene(sp, "2026-10-25");
        const trunk = pc.branches.find((b) => !b.ghost && !b.parentRef);
        assertEquals(
            trunk?.brushStyle,
            "woody-gnarl",
            `Desktop ${sp} trunk should use woody-gnarl brushStyle`,
        );
    }

    // 3. Rendering all 5 mobile species (incl. winter plum snowCushions & light-mode dewdrops) emits valid finite coords
    for (const species of SPECIES) {
        const scene = generateBotanicalScene(
            MODULES[species],
            390,
            844,
            species === "plum" ? "2026-12-07" : "2026-11-22",
            false,
        );
        for (const isDark of [false, true]) {
            const pal = buildBotanicalPalette(
                isDark,
                "#3b82f6",
                isDark ? "#f5f5f7" : "#1d1d1f",
                false,
                10,
                species,
            );
            const { ctx, stats, assertFiniteCoords } =
                createMockCanvasContext();
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene,
                    width: 390,
                    height: 844,
                    palette: pal,
                    rawProgress: 1,
                    reducedMotion: true,
                }),
            );
            assertFiniteCoords();
            assert(
                !stats.compositeOps.includes("destination-out"),
                `${species} (dark=${isDark}): must not use destination-out`,
            );
            assertEquals(stats.nonEmptyDash, 0);
            assertEquals(stats.fillText, 0);
        }
    }
});

Deno.test("generateBotanicalScene: tablet viewports (768x1024, 900x960, 1024x768, 1180x820) scale harmoniously without search-box intrusion", () => {
    const dateKey = "2026-10-25";

    // 1. Baseline desktop & embedded scales remain 100% unchanged
    const desktop = generateBotanicalScene(
        MODULES.ginkgo,
        1440,
        900,
        dateKey,
        false,
    );
    assert(
        Math.abs(desktop.scale - 1.0) < 1e-6,
        `1440x900 desktop scale should remain 1.0, got ${desktop.scale}`,
    );

    const embedded = generateBotanicalScene(
        MODULES.ginkgo,
        1440,
        810,
        dateKey,
        true,
    );
    assert(
        Math.abs(embedded.scale - 0.9) < 1e-6,
        `1440x810 embedded scale should remain 0.9, got ${embedded.scale}`,
    );

    // 2. Tablet sweet-spot scale ranges
    const tabletCases: Array<[number, number, number, number]> = [
        [768, 1024, 0.74, 0.84],
        [900, 960, 0.82, 0.92],
        [1024, 768, 0.78, 0.86],
        [1180, 820, 0.84, 0.92],
    ];
    for (const [w, h, minS, maxS] of tabletCases) {
        const scene = generateBotanicalScene(
            MODULES.ginkgo,
            w,
            h,
            dateKey,
            false,
        );
        assert(
            scene.scale >= minS && scene.scale <= maxS,
            `${w}x${h} tablet scale ${
                scene.scale.toFixed(4)
            } out of expected [${minS}, ${maxS}]`,
        );
    }

    // 3. All 5 species render cleanly & clear centered search box on portrait/square/landscape tablets
    for (const [w, h] of [[768, 1024], [900, 960], [1024, 768]] as const) {
        for (const species of SPECIES) {
            const scene = generateBotanicalScene(
                MODULES[species],
                w,
                h,
                species === "plum" ? "2026-12-07" : dateKey,
                false,
                { top: 0, right: 64, bottom: 0, left: 0 },
            );
            const pal = buildBotanicalPalette(
                false,
                "#3b82f6",
                "#1d1d1f",
                false,
                10,
                species,
            );
            const { ctx, stats, assertFiniteCoords } =
                createMockCanvasContext();
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene,
                    width: w,
                    height: h,
                    palette: pal,
                    rawProgress: 1,
                    reducedMotion: true,
                }),
            );
            assertFiniteCoords();
            assert(
                !stats.compositeOps.includes("destination-out"),
                `${species} ${w}x${h}: must not use destination-out`,
            );

            const xMin = w / 2 - 220;
            const xMax = w / 2 + 220;
            const yMin = h * 0.35;
            const yMax = h * 0.44;
            for (const b of scene.branches) {
                if (b.ghost) continue;
                for (const p of b.points) {
                    const inside = p.x >= xMin && p.x <= xMax &&
                        p.y >= yMin && p.y <= yMax;
                    assert(
                        !inside,
                        `${species} ${w}x${h}: branch point (${
                            p.x.toFixed(1)
                        }, ${p.y.toFixed(1)}) intruded centered search box`,
                    );
                }
            }
        }
    }

    // 4. Right dock inset shifts tablet trunk root further inward than desktop
    const findRootX = (scene: BotanicalScene): number => {
        const trunk = scene.branches.find((b) => !b.ghost && !b.parentRef);
        assert(trunk && trunk.points.length > 0, "Expected main trunk branch");
        return trunk.points[0].x;
    };
    const rightDock = { top: 0, right: 64, bottom: 0, left: 0 };
    const tabletNoDock = generateBotanicalScene(
        MODULES.ginkgo,
        900,
        960,
        dateKey,
        false,
    );
    const tabletWithDock = generateBotanicalScene(
        MODULES.ginkgo,
        900,
        960,
        dateKey,
        false,
        rightDock,
    );
    const desktopWithDock = generateBotanicalScene(
        MODULES.ginkgo,
        1440,
        900,
        dateKey,
        false,
        rightDock,
    );
    const tabletShift = findRootX(tabletNoDock) - findRootX(tabletWithDock);
    const desktopShift = findRootX(desktop) - findRootX(desktopWithDock);
    assert(
        Math.abs(tabletShift - 64 * 0.62) < 1.5,
        `900x960 tablet right-dock shift should be ~${
            (64 * 0.62).toFixed(1)
        }px, got ${tabletShift.toFixed(2)}px`,
    );
    assert(
        tabletShift > desktopShift + 10,
        `Tablet dock shift (${
            tabletShift.toFixed(2)
        }px) should exceed desktop shift (${desktopShift.toFixed(2)}px)`,
    );
});

Deno.test("unified light shaft & micro-motes: dual-mode Layer 1.5 bokeh, firefly consolidation, unidirectional drift, air wake, focus fadeout, and search clearance", () => {
    const rightGinkgo = desktopScene("ginkgo", "2026-10-25");
    const leftGinkgo = desktopScene("ginkgo", "2026-10-25", {
        sceneSide: "left",
    });
    const lightPal = rosePalette(false, false, 12, "ginkgo", {
        solidSurface: false,
    });
    const darkPal = rosePalette(true, false, 22, "ginkgo", {
        solidSurface: false,
    });

    // 1. Shaft weight peaks inside diagonal band on botanical side and vanishes in central search zone
    assert(
        evalLightShaftWeight(1160, 320, 1440, 900, 1, "right") > 0.5,
        "Expected strong light-shaft weight inside right-side diagonal shaft",
    );
    assert(
        evalLightShaftWeight(720, 320, 1440, 900, 1, "right") === 0,
        "Expected zero light-shaft weight in central search zone",
    );
    assert(
        evalLightShaftWeight(280, 320, 1440, 900, 1, "left") > 0.5,
        "Expected mirrored light-shaft weight on left-side scene",
    );

    // 2. Layer 1.5 ordering & zero hard-core / zero duplicate dark fireflies
    const rightEucalyptus = desktopScene("eucalyptus", "2026-10-25");
    for (const isDark of [false, true]) {
        const pal = isDark ? darkPal : lightPal;
        const baseScene = isDark ? rightEucalyptus : rightGinkgo;
        const strippedWithBranch: BotanicalScene = {
            ...baseScene,
            branches: baseScene.branches.filter((b) => !b.ghost).slice(0, 1),
            ornaments: [],
            rocks: [],
            visitorAnchor: isDark ? rightEucalyptus.visitorAnchor : null,
            rewardAnchor: null,
        };
        const events: string[] = [];
        const moteStopAlphas: number[] = [];
        const mock = createMockCanvasContext();
        const rawCtx = mock.ctx as unknown as {
            fill: () => void;
            stroke: () => void;
            createRadialGradient: (
                x0: number,
                y0: number,
                r0: number,
                x1: number,
                y1: number,
                r1: number,
            ) => CanvasGradient;
        };
        const origFill = rawCtx.fill;
        const origStroke = rawCtx.stroke;
        const origGrad = rawCtx.createRadialGradient;
        rawCtx.createRadialGradient = (x0, y0, r0, x1, y1, r1) => {
            const g = origGrad(x0, y0, r0, x1, y1, r1);
            if (r1 > 0 && r1 < 22) {
                events.push("mote-grad");
                return {
                    addColorStop: (offset: number, color: string) => {
                        if (offset === 0) moteStopAlphas.push(alphaOf(color));
                        g.addColorStop(offset, color);
                    },
                } as unknown as CanvasGradient;
            }
            return g;
        };
        rawCtx.fill = () => {
            events.push("fill");
            origFill();
        };
        rawCtx.stroke = () => {
            events.push("branch-stroke");
            origStroke();
        };
        const rt = createBotanicalRuntimeState();
        rt.nextGustSec = 999;
        rt.nextRoamSec = 999;
        renderBotanicalFrame(
            makeFrameArgs({
                ctx: mock.ctx,
                scene: strippedWithBranch,
                palette: pal,
                timeSec: 10,
                dt: 0.05,
                reducedMotion: false,
                lastDriftSpawn: 999,
                frameSeq: 1,
                runtime: rt,
            }),
        );
        assertEquals(rt.lightMotes.length, 2);
        const firstMoteIdx = events.indexOf("mote-grad");
        const firstBranchIdx = events.indexOf("branch-stroke");
        assert(
            firstMoteIdx >= 0 &&
                (firstBranchIdx === -1 || firstMoteIdx < firstBranchIdx),
            `dark=${isDark}: expected mote gradient strictly before foreground branch`,
        );
        // Dark mode must not emit legacy 16*scale firefly radial gradients (only 2 initial mote grads here)
        assertEquals(
            events.filter((e) => e === "mote-grad").length,
            2,
            `dark=${isDark}: expected exactly 2 initial mote radial gradients (no duplicate hard-core or legacy fireflies)`,
        );
        assert(
            Math.max(...moteStopAlphas) >= 0.22,
            `dark=${isDark}: expected genuinely visible mote peak alpha (>=0.22), got ${
                Math.max(...moteStopAlphas).toFixed(3)
            }`,
        );
    }

    // 3. Caps & suppression: desktop <= 3, mobile <= 2, embedded/reducedMotion/solidSurface/gongbi-line == 0
    {
        const rt = createBotanicalRuntimeState();
        rt.nextGustSec = 999;
        rt.nextRoamSec = 999;
        const { ctx } = createMockCanvasContext();
        let maxSeen = 0;
        for (let f = 1; f <= 300; f++) {
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: rightGinkgo,
                    palette: lightPal,
                    timeSec: 10 + f * 0.1,
                    dt: 0.1,
                    reducedMotion: false,
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: rt,
                }),
            );
            maxSeen = Math.max(maxSeen, rt.lightMotes.length);
            for (const m of rt.lightMotes) {
                assert(
                    m.x >= 1440 * 0.62 - 14 * rightGinkgo.scale,
                    `Right-side mote x=${m.x} must stay outside central search zone`,
                );
            }
        }
        assert(
            maxSeen >= 3 && maxSeen <= 4,
            `Desktop max lightMotes must stay in [3, 4], got ${maxSeen}`,
        );
        // Calm lightMotes must NOT force isBotanicalSceneActive to true
        assertEquals(
            isBotanicalSceneActive({
                runtime: rt,
                rawProgress: 1,
                timeSec: 40,
                scene: rightGinkgo,
                drifters: [],
                reducedMotion: false,
                embedded: false,
            }),
            false,
            "Calm ambient lightMotes must not force active 60fps mode",
        );

        // Mobile narrow cap <= 2
        const mobileGinkgo = generateBotanicalScene(
            MODULES.ginkgo,
            390,
            844,
            "2026-10-25",
            false,
        );
        const mobRt = createBotanicalRuntimeState();
        mobRt.nextGustSec = 999;
        mobRt.nextRoamSec = 999;
        let mobMax = 0;
        for (let f = 1; f <= 160; f++) {
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: mobileGinkgo,
                    width: 390,
                    height: 844,
                    palette: lightPal,
                    timeSec: 10 + f * 0.1,
                    dt: 0.1,
                    reducedMotion: false,
                    lastDriftSpawn: 999,
                    frameSeq: f,
                    runtime: mobRt,
                }),
            );
            mobMax = Math.max(mobMax, mobRt.lightMotes.length);
        }
        assert(
            mobMax >= 2 && mobMax <= 3,
            `Mobile max lightMotes must stay in [2, 3], got ${mobMax}`,
        );

        // Suppressed modes: embedded, reducedMotion, solidSurface, gongbi-line
        const gongbiPal = rosePalette(false, true, 12, "ginkgo", {
            photoSpread: 0.3,
        });
        assertEquals(gongbiPal.photoStyle, "gongbi-line");
        const solidPal = rosePalette(false, false, 12, "ginkgo", {
            solidSurface: true,
        });
        for (
            const cfg of [
                { embedded: true, reducedMotion: false, palette: lightPal },
                { embedded: false, reducedMotion: true, palette: lightPal },
                { embedded: false, reducedMotion: false, palette: solidPal },
                { embedded: false, reducedMotion: false, palette: gongbiPal },
            ]
        ) {
            const supRt = createBotanicalRuntimeState();
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene: rightGinkgo,
                    palette: cfg.palette,
                    timeSec: 10,
                    dt: 0.05,
                    reducedMotion: cfg.reducedMotion,
                    embedded: cfg.embedded,
                    lastDriftSpawn: 999,
                    frameSeq: 1,
                    runtime: supRt,
                }),
            );
            assertEquals(supRt.lightMotes.length, 0);
        }
    }

    // 4. Unidirectional drift (leftward on right-side, rightward on left-side, upward thermal lift), air wake & focus fadeout
    {
        const { ctx } = createMockCanvasContext();
        for (
            const [scene, expectedSign] of [
                [rightGinkgo, -1],
                [leftGinkgo, 1],
            ] as const
        ) {
            const rt = createBotanicalRuntimeState();
            rt.nextGustSec = 999;
            rt.nextRoamSec = 999;
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene,
                    palette: darkPal,
                    timeSec: 10,
                    dt: 0.05,
                    reducedMotion: false,
                    lastDriftSpawn: 999,
                    frameSeq: 1,
                    runtime: rt,
                }),
            );
            assertEquals(rt.lightMotes.length, 2);
            const first = rt.lightMotes[0];
            const startX = first.x;
            const startY = first.y;
            if (scene.side === "left") {
                assert(
                    startX <= 1440 * 0.38,
                    `Left-side mote x=${startX} must stay outside central search zone`,
                );
            }
            // Step 3 seconds smoothly (and exercise dark-mode fireflyBoostStartSec)
            rt.fireflyBoostStartSec = 10.5;
            for (let f = 2; f <= 61; f++) {
                renderBotanicalFrame(
                    makeFrameArgs({
                        ctx,
                        scene,
                        palette: darkPal,
                        timeSec: 10 + f * 0.05,
                        dt: 0.05,
                        reducedMotion: false,
                        lastDriftSpawn: 999,
                        frameSeq: f,
                        runtime: rt,
                    }),
                );
            }
            const dx = first.x - startX;
            const dy = first.y - startY;
            assert(
                dx * expectedSign > 10,
                `side=${scene.side}: expected clear unidirectional horizontal drift (${dx.toFixed(1)})`,
            );
            assert(
                dy < -5,
                `side=${scene.side}: expected gentle upward thermal lift (dy=${dy.toFixed(1)})`,
            );

            // Pointer air wake imparts non-zero wake velocity
            renderBotanicalFrame(
                makeFrameArgs({
                    ctx,
                    scene,
                    palette: darkPal,
                    timeSec: 13.1,
                    dt: 0.05,
                    reducedMotion: false,
                    pointer: {
                        x: first.x + 12,
                        y: first.y + 8,
                        vx: 180,
                        vy: -90,
                        lastT: 100,
                        lastRustleSpawn: 999,
                    },
                    lastDriftSpawn: 999,
                    frameSeq: 62,
                    runtime: rt,
                }),
            );
            assert(
                Math.hypot(first.wakeVx, first.wakeVy) > 0.5,
                "Moving pointer near mote must impart smooth air-wake velocity",
            );

            // Search focus drains all motes smoothly within 1.2s
            for (let f = 1; f <= 24; f++) {
                renderBotanicalFrame(
                    makeFrameArgs({
                        ctx,
                        scene,
                        palette: darkPal,
                        timeSec: 13.1 + f * 0.05,
                        dt: 0.05,
                        reducedMotion: false,
                        searchFocused: true,
                        lastDriftSpawn: 999,
                        frameSeq: 62 + f,
                        runtime: rt,
                    }),
                );
            }
            assertEquals(
                rt.lightMotes.length,
                0,
                "searchFocused=true must smoothly fade out and clear all lightMotes within 1.2s",
            );
        }
    }
});

Deno.test("botanical textures: seamless high-dynamic-range assets exist within 90KB budget and dead rock-cun mask is removed", async () => {
    const dir = "web/public/textures";
    let deadExists = true;
    try {
        await Deno.stat(`${dir}/botanical-rock-cun-mask.webp`);
    } catch (err) {
        if (err instanceof Deno.errors.NotFound) deadExists = false;
        else throw err;
    }
    assertEquals(
        deadExists,
        false,
        "Dead asset botanical-rock-cun-mask.webp must be removed",
    );

    const files = [
        "botanical-wash-mask.webp",
        "botanical-dry-brush-mask.webp",
        "xuan-paper-light.webp",
        "silk-grain-dark.webp",
    ];
    let totalBytes = 0;
    for (const f of files) {
        const st = await Deno.stat(`${dir}/${f}`);
        assert(st.size > 0, `Expected non-empty texture ${f}`);
        totalBytes += st.size;
    }
    assert(
        totalBytes <= 90 * 1024,
        `Expected combined texture size <= 90KB, got ${totalBytes} bytes`,
    );

    const analyzeChannel = async (
        path: string,
        channel: number,
    ) => {
        const { data, info } = await sharp(path)
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
        const { width: w, height: h, channels } = info;
        const n = w * h;
        const vals = new Uint8Array(n);
        let sum = 0;
        for (let i = 0; i < n; i++) {
            const v = data[i * channels + channel];
            vals[i] = v;
            sum += v;
        }
        const mean = sum / n;
        let varSum = 0;
        for (let i = 0; i < n; i++) {
            const d = vals[i] - mean;
            varSum += d * d;
        }
        const std = Math.sqrt(varSum / n);
        const sorted = Uint8Array.from(vals).sort();
        const p10 = sorted[Math.floor(n * 0.1)];
        const p90 = sorted[Math.floor(n * 0.9)];
        let centerV = 0;
        for (let y = 0; y < h; y++) {
            centerV += Math.abs(vals[y * w + (w >> 1) - 1] - vals[y * w + (w >> 1)]);
        }
        centerV /= h;
        let adjH = 0;
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w - 1; x++) {
                adjH += Math.abs(vals[y * w + x] - vals[y * w + x + 1]);
            }
        }
        adjH /= h * (w - 1);
        return { mean, std, p10, p90, centerV, adjH };
    };

    const wash = await analyzeChannel(`${dir}/botanical-wash-mask.webp`, 3);
    assert(wash.p10 <= 25 && wash.p90 >= 215 && wash.p90 - wash.p10 >= 150, `wash-mask dynamic range too narrow: p10=${wash.p10}, p90=${wash.p90}`);
    assert(wash.centerV <= wash.adjH * 1.45, `wash-mask has vertical center seam: ${wash.centerV} vs ${wash.adjH}`);

    const brush = await analyzeChannel(`${dir}/botanical-dry-brush-mask.webp`, 3);
    assert(brush.p90 - brush.p10 >= 160, `dry-brush-mask dynamic range too narrow: p10=${brush.p10}, p90=${brush.p90}`);

    const xuan = await analyzeChannel(`${dir}/xuan-paper-light.webp`, 0);
    assert(xuan.std >= 7 && xuan.std <= 15, `xuan-paper-light std out of range: ${xuan.std}`);

    const silk = await analyzeChannel(`${dir}/silk-grain-dark.webp`, 0);
    assert(silk.mean >= 120 && silk.mean <= 136, `silk-grain-dark mean must stay near neutral 128, got ${silk.mean}`);
    assert(silk.std >= 10 && silk.std <= 18, `silk-grain-dark std out of range: ${silk.std}`);
});

Deno.test("botanical cache: layered wash mask, pooled woody dry-brush feibai, 0 main-canvas destination-out, and graceful degradation", () => {
    const washImg = { tag: "wash" } as unknown as CanvasImageSource;
    const dryBrushImg = { tag: "dryBrush" } as unknown as CanvasImageSource;
    const mockTextures: BotanicalTexturePack = {
        washMask: washImg,
        dryBrushMask: dryBrushImg,
        dryBrushProfile: null,
    };

    const makeRecordingFactory = () => {
        const patternOps: Array<{
            image: CanvasImageSource;
            gco: string;
            alpha: number;
            surfaceW: number;
            surfaceH: number;
        }> = [];
        const fillOps: Array<{
            gco: string;
            alpha: number;
            surfaceW: number;
            surfaceH: number;
        }> = [];
        let createdSurfaces = 0;
        const factory: SurfaceFactory = (w, h) => {
            createdSurfaces++;
            const { ctx } = createMockCanvasContext();
            let lastPatternImage: CanvasImageSource | null = null;
            const ext = ctx as unknown as Record<string, unknown>;
            ext.globalAlpha = 1;
            const stateStack: Array<{ gco: string; alpha: number }> = [];
            const origSave = ctx.save.bind(ctx);
            const origRestore = ctx.restore.bind(ctx);
            ext.save = () => {
                stateStack.push({
                    gco: ctx.globalCompositeOperation,
                    alpha: Number(ext.globalAlpha),
                });
                origSave();
            };
            ext.restore = () => {
                const prev = stateStack.pop();
                if (prev) {
                    ctx.globalCompositeOperation = prev
                        .gco as GlobalCompositeOperation;
                    ext.globalAlpha = prev.alpha;
                }
                origRestore();
            };
            ext.createPattern = (img: CanvasImageSource) => {
                lastPatternImage = img;
                return { __patternFor: img } as unknown as CanvasPattern;
            };
            ext.fillRect = () => {
                if (
                    lastPatternImage &&
                    (ctx.globalCompositeOperation === "destination-out" ||
                        ctx.globalCompositeOperation === "source-atop")
                ) {
                    patternOps.push({
                        image: lastPatternImage,
                        gco: ctx.globalCompositeOperation,
                        alpha: Number(ext.globalAlpha),
                        surfaceW: w,
                        surfaceH: h,
                    });
                }
            };
            const origFill = ctx.fill.bind(ctx);
            ext.fill = (...args: Parameters<CanvasRenderingContext2D["fill"]>) => {
                if (
                    ctx.globalCompositeOperation === "destination-out" ||
                    ctx.globalCompositeOperation === "source-atop"
                ) {
                    fillOps.push({
                        gco: ctx.globalCompositeOperation,
                        alpha: Number(ext.globalAlpha),
                        surfaceW: w,
                        surfaceH: h,
                    });
                }
                return origFill(...args);
            };
            ext.setTransform = () => {};
            return {
                canvas: { width: w, height: h } as unknown as HTMLCanvasElement,
                ctx,
            };
        };
        return {
            factory,
            patternOps,
            fillOps,
            getCreatedSurfaces: () => createdSurfaces,
        };
    };

    // 1. Woody species (plum/maple/ginkgo): 0 main-canvas destination-out, offscreen branchScratch feibai + 0 new surfaces on frame 2
    for (const species of ["plum", "maple", "ginkgo"] as const) {
        const scene = desktopScene(species, "2026-10-25");
        const pal = rosePalette(false, false, 20, species);
        const { ctx: mainCtx, stats: mainStats } = createMockCanvasContext();
        const rec = makeRecordingFactory();
        const cache = createBotanicalRenderCache(rec.factory);

        renderBotanicalFrame(
            makeFrameArgs({
                ctx: mainCtx,
                scene,
                palette: pal,
                cache,
                textures: mockTextures,
                frameSeq: 1,
            }),
        );
        assert(
            !mainStats.compositeOps.includes("destination-out"),
            `${species}: main canvas must never receive destination-out`,
        );
        assert(
            rec.fillOps.some((op) => op.gco === "destination-out"),
            `${species}: expected offscreen branchScratch destination-out feibai`,
        );
        assert(
            rec.fillOps.some((op) => op.gco === "source-atop"),
            `${species}: expected offscreen branchScratch source-atop bark drag`,
        );
        assert(
            rec.patternOps.some((op) => op.gco === "destination-out" && op.image === washImg),
            `${species}: expected washMask destination-out on ornaments/atmosphere`,
        );
        assert(
            rec.patternOps.some((op) => op.gco === "source-atop"),
            `${species}: expected tinted washMask source-atop ink pooling inside afterWash`,
        );

        const surfacesAfterFrame1 = rec.getCreatedSurfaces();
        renderBotanicalFrame(
            makeFrameArgs({
                ctx: mainCtx,
                scene,
                palette: pal,
                cache,
                textures: mockTextures,
                frameSeq: 2,
            }),
        );
        assertEquals(
            rec.getCreatedSurfaces(),
            surfacesAfterFrame1,
            `${species}: frame 2 must reuse cached surfaces and branchScratch with 0 new allocations`,
        );
    }

    // 2. Fern does NOT run woody branchScratch feibai, but still gets washMask on pinnae & atmosphere
    {
        const fernScene = desktopScene("fern", "2026-07-12");
        const pal = rosePalette(false, false, 10, "fern");
        const { ctx: mainCtx } = createMockCanvasContext();
        const rec = makeRecordingFactory();
        const cache = createBotanicalRenderCache(rec.factory);

        renderBotanicalFrame(
            makeFrameArgs({
                ctx: mainCtx,
                scene: fernScene,
                palette: pal,
                cache,
                textures: null,
                frameSeq: 1,
            }),
        );
        assertEquals(rec.patternOps.length, 0, "No mask ops when textures is null");
        const countBefore = rec.getCreatedSurfaces();

        renderBotanicalFrame(
            makeFrameArgs({
                ctx: mainCtx,
                scene: fernScene,
                palette: pal,
                cache,
                textures: mockTextures,
                frameSeq: 2,
            }),
        );
        assert(
            rec.getCreatedSurfaces() > countBefore,
            "Cache must invalidate and rebuild when textures pack arrives",
        );
        assertEquals(
            rec.fillOps.length,
            0,
            "Fern soft rachises must not trigger woody branchScratch dry-brush feibai",
        );
        assert(
            rec.patternOps.some((op) => op.image === washImg && op.gco === "destination-out"),
            "Fern ornaments & atmosphere must receive washMask",
        );
    }

    // 3. gongbi-line and solidSurface bypass all texture masks & offscreen dry-brush
    const plumScene = desktopScene("plum", "2026-02-06");
    for (
        const pal of [
            rosePalette(false, true, 10, "plum", { photoSpread: 0.35 }),
            rosePalette(false, false, 10, "plum", { solidSurface: true }),
        ]
    ) {
        const { ctx } = createMockCanvasContext();
        const rec = makeRecordingFactory();
        const cache = createBotanicalRenderCache(rec.factory);
        renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: plumScene,
                palette: pal,
                cache,
                textures: mockTextures,
                frameSeq: 3,
            }),
        );
        assertEquals(
            rec.patternOps.length,
            0,
            `Expected 0 pattern mask ops for photoStyle=${pal.photoStyle}, solidSurface=${pal.solidSurface}`,
        );
        assertEquals(
            rec.fillOps.length,
            0,
            `Expected 0 branch dry-brush ops for photoStyle=${pal.photoStyle}, solidSurface=${pal.solidSurface}`,
        );
    }

    // 4. Partial texture packs degrade cleanly without throwing
    for (
        const partial of [
            { washMask: washImg, dryBrushMask: null, dryBrushProfile: null },
            { washMask: null, dryBrushMask: dryBrushImg, dryBrushProfile: null },
        ] satisfies BotanicalTexturePack[]
    ) {
        const { ctx } = createMockCanvasContext();
        const rec = makeRecordingFactory();
        const cache = createBotanicalRenderCache(rec.factory);
        renderBotanicalFrame(
            makeFrameArgs({
                ctx,
                scene: plumScene,
                palette: rosePalette(false, false, 2, "plum"),
                cache,
                textures: partial,
                frameSeq: 4,
            }),
        );
        if (partial.washMask) {
            assert(rec.patternOps.length > 0, "washMask-only pack must still apply wash masks");
            assertEquals(rec.fillOps.length, 0, "washMask-only pack must skip branch dry-brush");
        } else {
            assertEquals(rec.patternOps.length, 0, "dryBrush-only pack must skip wash masks");
            assert(rec.fillOps.length > 0, "dryBrush-only pack must still apply branch dry-brush");
        }
    }
});

Deno.test("branch junction continuity: side branches stay narrower than host, safe embed never pokes through, and trunk continuations match width", () => {
    const viewports = [
        { name: "desktop", w: 1440, h: 900 },
        { name: "tablet", w: 1024, h: 768 },
        { name: "mobile", w: 390, h: 844 },
    ] as const;
    const archetypes: readonly BotanicalArchetype[] = [0, 1, 2];

    for (const species of SPECIES) {
        for (const vp of viewports) {
            for (const arch of archetypes) {
                const scene = generateBotanicalScene(
                    MODULES[species],
                    vp.w,
                    vp.h,
                    species === "plum" ? "2026-01-20" : "2026-10-25",
                    false,
                    undefined,
                    { archetype: arch },
                );
                for (const b of scene.branches) {
                    if (b.ghost || b.midground || !b.parentRef) continue;
                    const parentHw = evalParentJunctionHalfWidth(b, species);
                    assert(parentHw !== null, `${species} ${vp.name}: expected parentHw`);
                    const startWFactor = b.points[0]?.wFactor ?? 1;
                    const childStartHw = evalBranchRenderedHalfWidth(
                        b,
                        species,
                        0,
                        startWFactor,
                    );

                    if (b.isContinuation) {
                        const parent = b.parentRef.branch;
                        const parentEndFactor =
                            parent.points[parent.points.length - 1]?.wFactor ??
                                1;
                        const parentEndHw = evalBranchNominalHalfWidth(
                            parent,
                            species,
                            1,
                            parentEndFactor,
                        );
                        const relDiff = Math.abs(childStartHw - parentEndHw) /
                            Math.max(parentEndHw, 0.5);
                        assert(
                            relDiff <= 0.18,
                            `${species} ${vp.name} arch=${arch}: continuation width mismatch child=${
                                childStartHw.toFixed(2)
                            } vs parentEnd=${parentEndHw.toFixed(2)}`,
                        );
                    } else if (species !== "fern") {
                        assert(
                            childStartHw <= parentHw * 0.88 + 1e-4,
                            `${species} ${vp.name} arch=${arch}: side branch root (${
                                childStartHw.toFixed(2)
                            }) must stay <= 0.88 * parentHw (${
                                (parentHw * 0.88).toFixed(2)
                            })`,
                        );
                        const embed = evalSafeBranchEmbed(
                            childStartHw,
                            parentHw,
                            scene.scale,
                        );
                        assert(
                            embed + childStartHw <= parentHw + 0.25,
                            `${species} ${vp.name} arch=${arch}: embed (${
                                embed.toFixed(2)
                            }) + rootHw (${
                                childStartHw.toFixed(2)
                            }) protrudes beyond parentHw (${parentHw.toFixed(2)})`,
                        );
                    }
                }
            }
        }
    }
});

Deno.test("generateBotanicalScene: branches keep smooth curvature without post-generation kinks across desktop viewports", () => {
    const viewports: readonly (readonly [number, number])[] = [
        [1063, 945],
        [1440, 900],
    ];
    const dates = ["2026-03-20", "2026-06-21", "2026-12-16"];
    const archetypes: readonly BotanicalArchetype[] = [0, 1, 2];

    for (const species of SPECIES) {
        for (const [w, h] of viewports) {
            for (const dateKey of dates) {
                for (const arch of archetypes) {
                    const scene = generateBotanicalScene(
                        MODULES[species],
                        w,
                        h,
                        dateKey,
                        false,
                        { top: 0, right: 64, bottom: 0, left: 0 },
                        { archetype: arch },
                    );
                    for (let bi = 0; bi < scene.branches.length; bi++) {
                        const b = scene.branches[bi];
                        if (b.ghost) continue;
                        for (let i = 1; i < b.points.length - 1; i++) {
                            const p0 = b.points[i - 1];
                            const p1 = b.points[i];
                            const p2 = b.points[i + 1];
                            const a1 = Math.atan2(p1.y - p0.y, p1.x - p0.x);
                            const a2 = Math.atan2(p2.y - p1.y, p2.x - p1.x);
                            let diff = Math.abs(a2 - a1);
                            if (diff > Math.PI) diff = 2 * Math.PI - diff;
                            const deg = (diff * 180) / Math.PI;
                            assert(
                                deg < 30,
                                `${species} ${w}x${h} ${dateKey} arch=${arch} branch#${bi}[${i}]: sharp kink ${
                                    deg.toFixed(1)
                                }deg`,
                            );
                        }
                    }
                }
            }
        }
    }
});

Deno.test("high-resolution scaling curve: 2K/ultrawide/4K/5K scale monotonically with soft saturation and clear centered search box", () => {
    const dateKey = "2026-10-25";

    const s1440 = generateBotanicalScene(MODULES.ginkgo, 1440, 900, dateKey, false).scale;
    const sEmb = generateBotanicalScene(MODULES.ginkgo, 1440, 810, dateKey, true).scale;
    const s1080 = generateBotanicalScene(MODULES.ginkgo, 1920, 1080, dateKey, false).scale;
    const s2k125 = generateBotanicalScene(MODULES.ginkgo, 2048, 1152, dateKey, false).scale;
    const s2k = generateBotanicalScene(MODULES.ginkgo, 2560, 1440, dateKey, false).scale;
    const s4k = generateBotanicalScene(MODULES.ginkgo, 3840, 2160, dateKey, false).scale;
    const s5k = generateBotanicalScene(MODULES.ginkgo, 5120, 2880, dateKey, false).scale;

    assert(Math.abs(s1440 - 1.0) < 1e-6, `Expected 1440x900 scale 1.0, got ${s1440}`);
    assert(Math.abs(sEmb - 0.9) < 1e-6, `Expected 1440x810 embedded scale 0.9, got ${sEmb}`);
    assert(
        s1440 < s1080 && s1080 < s2k125 && s2k125 < s2k && s2k < s4k && s4k < s5k,
        `Expected strictly monotonic desktop scales: ${[s1440, s1080, s2k125, s2k, s4k, s5k].map((v) => v.toFixed(3)).join(" < ")}`,
    );
    assert(Math.abs(s1080 - 1.175) < 0.005, `Expected 1080p scale ~1.175, got ${s1080}`);
    assert(Math.abs(s2k - 1.42) < 0.005, `Expected 2K scale ~1.42, got ${s2k}`);
    assert(Math.abs(s4k - 1.70) < 0.005, `Expected 4K scale ~1.70, got ${s4k}`);
    assert(Math.abs(s5k - 1.80) < 1e-6, `Expected 5K scale capped at 1.80, got ${s5k}`);

    const highResViewports: readonly (readonly [number, number])[] = [
        [2560, 1440],
        [3440, 1440],
        [3840, 2160],
    ];
    const archetypes: readonly BotanicalArchetype[] = [0, 1, 2];

    for (const [w, h] of highResViewports) {
        const searchW = Math.min(620, Math.max(580, w * 0.32));
        const xMin = (w - searchW) / 2;
        const xMax = (w + searchW) / 2;
        const yMin = h * 0.36 - 25;
        const yMax = h * 0.36 + 25;

        for (const species of SPECIES) {
            const pal = rosePalette(false, false, 14, species);
            for (const arch of archetypes) {
                const scene = generateBotanicalScene(
                    MODULES[species],
                    w,
                    h,
                    species === "plum" ? "2026-12-07" : dateKey,
                    false,
                    undefined,
                    { archetype: arch },
                );
                renderCheckedFrame({
                    scene,
                    width: w,
                    height: h,
                    palette: pal,
                });
                for (const b of scene.branches) {
                    if (b.ghost) continue;
                    for (const p of b.points) {
                        const inside = p.x >= xMin && p.x <= xMax &&
                            p.y >= yMin && p.y <= yMax;
                        assert(
                            !inside,
                            `${species} ${w}x${h} arch=${arch}: point (${p.x.toFixed(1)}, ${p.y.toFixed(1)}) intruded search box`,
                        );
                    }
                }
            }
        }
    }
});

Deno.test("plum hanging archetype (archetype=2): preserves aspect ratio across 1024..4K and falls back to upright on portrait viewports", () => {
    const measureFgBox = (scene: BotanicalScene, w: number, h: number) => {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const b of scene.branches) {
            if (b.ghost) continue;
            for (const p of b.points) {
                if (p.x < minX) minX = p.x;
                if (p.x > maxX) maxX = p.x;
                if (p.y < minY) minY = p.y;
                if (p.y > maxY) maxY = p.y;
            }
        }
        return {
            bw: Math.min(w, maxX) - Math.max(0, minX),
            bh: Math.min(h, maxY) - Math.max(0, minY),
        };
    };

    for (
        const [w, h] of [
            [1024, 768],
            [1440, 900],
            [2560, 1440],
            [3840, 2160],
        ] as const
    ) {
        const scene = generateBotanicalScene(
            MODULES.plum,
            w,
            h,
            "2026-12-07",
            false,
            undefined,
            { archetype: 2 },
        );
        const { bw, bh } = measureFgBox(scene, w, h);
        const ratio = bh / Math.max(1, bw);
        assert(
            ratio >= 0.65 && ratio <= 0.85,
            `plum(a=2) ${w}x${h}: expected H/W in [0.65, 0.85], got ${ratio.toFixed(3)} (${Math.round(bw)}x${Math.round(bh)})`,
        );
    }

    // Portrait tablets and vertical desktop monitors must avoid hanging across centered search box
    for (
        const [w, h, xMin, xMax, yMin, yMax] of [
            [768, 1024, 768 / 2 - 220, 768 / 2 + 220, 1024 * 0.35, 1024 * 0.44],
            [820, 1180, 820 / 2 - 220, 820 / 2 + 220, 1180 * 0.35, 1180 * 0.44],
            [1080, 1920, 1080 / 2 - 290, 1080 / 2 + 290, 1920 * 0.36 - 25, 1920 * 0.36 + 25],
        ] as const
    ) {
        const scene = generateBotanicalScene(
            MODULES.plum,
            w,
            h,
            "2026-12-07",
            false,
            undefined,
            { archetype: 2 },
        );
        for (const b of scene.branches) {
            if (b.ghost) continue;
            for (const p of b.points) {
                const inside = p.x >= xMin && p.x <= xMax &&
                    p.y >= yMin && p.y <= yMax;
                assert(
                    !inside,
                    `plum(a=2) portrait ${w}x${h}: point (${p.x.toFixed(1)}, ${p.y.toFixed(1)}) intruded search box`,
                );
            }
        }
    }
});

Deno.test("foldable / wide-portrait viewports (640x844, 740x844, 740x600): keep scale <= 0.96 and converge horizontal canopy span", () => {
    const phone390 = generateBotanicalScene(MODULES.plum, 390, 844, "2026-11-22", false);
    const phone430 = generateBotanicalScene(MODULES.plum, 430, 932, "2026-11-22", false);
    assert(Math.abs(phone390.scale - 390 / 420) < 1e-6);
    assert(Math.abs(phone430.scale - 0.96) < 1e-6);

    for (
        const [w, h] of [
            [640, 844],
            [740, 844],
            [740, 600],
        ] as const
    ) {
        for (const species of SPECIES) {
            const scene = generateBotanicalScene(
                MODULES[species],
                w,
                h,
                "2026-11-22",
                false,
            );
            assert(
                scene.scale <= 0.96,
                `${species} ${w}x${h}: expected portrait scale <= 0.96, got ${scene.scale}`,
            );
            let minX = Infinity;
            for (const b of scene.branches) {
                for (const p of b.points) {
                    if (!b.ghost && p.x < minX) minX = p.x;
                    assert(
                        p.y <= h * 0.40,
                        `${species} ${w}x${h}: branch escaped upper canopy at y=${p.y.toFixed(1)}`,
                    );
                }
            }
            assert(
                minX > w * 0.30,
                `${species} ${w}x${h}: expected converged horizontal span (minX > ${(w * 0.30).toFixed(1)}), got ${minX.toFixed(1)}`,
            );
        }
    }
});

Deno.test("4K offscreen cache bounds: atmosphereCanvas caps long edge <= 1920 and branchScratch allocates tight bBox with frame-2 reuse", () => {
    const washImg = { tag: "washMask" } as unknown as CanvasImageSource;
    const dryImg = { tag: "dryBrushMask" } as unknown as CanvasImageSource;
    const mockTextures: BotanicalTexturePack = {
        washMask: washImg,
        dryBrushMask: dryImg,
        dryBrushProfile: null,
    };

    for (const species of ["plum", "ginkgo"] as const) {
        const allocated: Array<{ w: number; h: number }> = [];
        const factory: SurfaceFactory = (pw, ph) => {
            allocated.push({ w: pw, h: ph });
            const { ctx } = createMockCanvasContext();
            const raw = ctx as unknown as Record<string, unknown>;
            raw.createPattern = () => ({});
            raw.fillRect = () => {};
            raw.globalAlpha = 1;
            return {
                canvas: { width: pw, height: ph } as unknown as HTMLCanvasElement,
                ctx,
            };
        };

        const scene = generateBotanicalScene(
            MODULES[species],
            3840,
            2160,
            "2026-10-25",
            false,
        );
        const pal = rosePalette(false, false, 14, species);
        const cache = createBotanicalRenderCache(factory);
        const { ctx: mainCtx } = createMockCanvasContext();

        renderBotanicalFrame(
            makeFrameArgs({
                ctx: mainCtx,
                scene,
                width: 3840,
                height: 2160,
                palette: pal,
                cache,
                textures: mockTextures,
                dpr: 1,
                frameSeq: 1,
            }),
        );

        assert(cache.atmosphereCanvas !== null, `${species}: expected atmosphereCanvas`);
        const atmo = cache.atmosphereCanvas as unknown as { width: number; height: number };
        assert(
            Math.max(atmo.width, atmo.height) <= 1920,
            `${species}: atmosphereCanvas long edge must be <= 1920, got ${atmo.width}x${atmo.height}`,
        );
        assert(
            cache.branchScratchPixelW > 0 && cache.branchScratchPixelW < 3840 &&
                cache.branchScratchPixelH > 0 && cache.branchScratchPixelH < 2160,
            `${species}: branchScratch should be smaller than 3840x2160, got ${cache.branchScratchPixelW}x${cache.branchScratchPixelH}`,
        );

        const countAfterFrame1 = allocated.length;
        renderBotanicalFrame(
            makeFrameArgs({
                ctx: mainCtx,
                scene,
                width: 3840,
                height: 2160,
                palette: pal,
                cache,
                textures: mockTextures,
                dpr: 1,
                frameSeq: 2,
            }),
        );
        assertEquals(
            allocated.length,
            countAfterFrame1,
            `${species}: frame 2 on 4K must reuse cached surfaces without reallocating`,
        );
    }
});

Deno.test("BotanicalCachePool: keeps Light and Dark warm with 0 reallocations on toggle, shares branchScratch, and caps mobile atmosphere <= 1024", () => {
    const washImg = { tag: "washMask" } as unknown as CanvasImageSource;
    const dryImg = { tag: "dryBrushMask" } as unknown as CanvasImageSource;
    const mockTextures: BotanicalTexturePack = {
        washMask: washImg,
        dryBrushMask: dryImg,
        dryBrushProfile: null,
    };

    const allocated: Array<{ w: number; h: number }> = [];
    const factory: SurfaceFactory = (pw, ph) => {
        allocated.push({ w: pw, h: ph });
        const { ctx } = createMockCanvasContext();
        const raw = ctx as unknown as Record<string, unknown>;
        raw.createPattern = () => ({});
        raw.fillRect = () => {};
        raw.globalAlpha = 1;
        return {
            canvas: { width: pw, height: ph } as unknown as HTMLCanvasElement,
            ctx,
        };
    };

    const scene = generateBotanicalScene(
        MODULES.plum,
        390,
        844,
        "2026-12-19",
        false,
    );
    const pool = createBotanicalCachePool<BotanicalPalette>(factory, 2);
    const { ctx: mainCtx } = createMockCanvasContext();
    const geom = "1|390x844|2|right|tex";

    // Cold light render
    const light1 = pool.acquire("light", geom, () =>
        rosePalette(false, false, 12, "plum")
    );
    renderBotanicalFrame(
        makeFrameArgs({
            ctx: mainCtx,
            scene,
            width: 390,
            height: 844,
            palette: light1.palette,
            cache: light1.cache,
            textures: mockTextures,
            dpr: 2,
            frameSeq: 1,
        }),
    );
    const atmo = light1.cache.atmosphereCanvas as unknown as {
        width: number;
        height: number;
    };
    assert(
        Math.max(atmo.width, atmo.height) <= 1024 &&
            Math.max(atmo.width, atmo.height) <= 844,
        `expected mobile atmosphereCanvas at 1x (<=844px), got ${atmo.width}x${atmo.height}`,
    );
    const lightScratch = light1.cache.branchScratch;
    assert(lightScratch !== null, "expected shared branchScratch");

    // Cold dark render shares branchScratch from light slot
    const dark1 = pool.acquire("dark", geom, () =>
        rosePalette(true, false, 12, "plum")
    );
    assertEquals(dark1.cache.branchScratch, lightScratch);
    renderBotanicalFrame(
        makeFrameArgs({
            ctx: mainCtx,
            scene,
            width: 390,
            height: 844,
            palette: dark1.palette,
            cache: dark1.cache,
            textures: mockTextures,
            dpr: 2,
            frameSeq: 2,
        }),
    );
    assertEquals(pool.size(), 2);
    const warmCount = allocated.length;

    // Repeated Light -> Dark -> Light toggles must allocate 0 new surfaces
    for (const [idx, key] of (["light", "dark", "light", "dark"] as const).entries()) {
        const entry = pool.acquire(key, geom, () => {
            throw new Error(`unexpected cold palette rebuild for ${key}`);
        });
        renderBotanicalFrame(
            makeFrameArgs({
                ctx: mainCtx,
                scene,
                width: 390,
                height: 844,
                palette: entry.palette,
                cache: entry.cache,
                textures: mockTextures,
                dpr: 2,
                frameSeq: 10 + idx,
            }),
        );
    }
    assertEquals(
        allocated.length,
        warmCount,
        "Expected 0 offscreen canvas allocations when toggling between warm Light and Dark slots",
    );

    // Geometry change clears both slots
    pool.acquire("light", "2|1440x900|1|right|tex", () =>
        rosePalette(false, false, 12, "plum")
    );
    assertEquals(pool.size(), 1);
});

Deno.test("resolveBotanicalCanvasDpr: caps 4K full-screen canvases to pixel budget while keeping compact/embedded sharp", () => {
    assertEquals(BOTANICAL_MAX_CANVAS_PIXELS, 2560 * 1440);
    // 1080P@1x and 1440P@1x keep native DPR
    assertEquals(resolveBotanicalCanvasDpr(1920, 1080, 1, false), 1);
    assertEquals(resolveBotanicalCanvasDpr(2560, 1440, 1, false), 1);
    // 4K displays cap backing store near 1440p budget (floor 0.75 at 1x)
    assertEquals(resolveBotanicalCanvasDpr(1920, 1080, 2, false), 1.33);
    assertEquals(resolveBotanicalCanvasDpr(2560, 1440, 1.5, false), 1);
    assertEquals(resolveBotanicalCanvasDpr(3840, 2160, 1, false), 0.75);
    // Mobile high DPR caps at 2x
    assertEquals(resolveBotanicalCanvasDpr(390, 844, 3, false), 2);
    // Embedded previews always cap at 2x regardless of size
    assertEquals(resolveBotanicalCanvasDpr(3840, 2160, 2, true), 2);
    assertEquals(resolveBotanicalCanvasDpr(440, 248, 3, true), 2);
    // Invalid dimensions or DPR fall back safely
    assertEquals(resolveBotanicalCanvasDpr(0, 0, 2, false), 2);
    assertEquals(resolveBotanicalCanvasDpr(1920, 1080, Number.NaN, false), 1);
});
