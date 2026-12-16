import {
    branchIndex,
    branchTime,
    clamp,
    easeOutCubic,
    lerp,
    lerpPoint,
    sampleBranch,
    sampleWoodyBranch,
} from "../physics.ts";
import {
    drawLeafStem,
    fillRadialWash,
    strokeGongbiOutline,
    strokeWaterline,
} from "../strokes.ts";
import type {
    BotanicalOrnament,
    BotanicalPalette,
    BotanicalRewardAnchor,
    BotanicalSceneGenContext,
    BotanicalSpeciesModule,
    BotanicalVisitorAnchor,
    BranchData,
    FireflySeed,
    GinkgoOrnament,
    TintRole,
} from "../types.ts";

function drawGinkgoLeaf(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    o: GinkgoOrnament,
    p: number,
    pal: BotanicalPalette,
    layerA: number,
    afterWash?: (ctx: CanvasRenderingContext2D) => void,
): void {
    const stemP = easeOutCubic(clamp(p / 0.24, 0, 1));
    const washP = easeOutCubic(clamp((p - 0.14) / 0.58, 0, 1));
    const detailP = easeOutCubic(clamp((p - 0.45) / 0.55, 0, 1));
    if (stemP <= 0.01) return;

    const s = o.size;
    const stem = o.stemLen * stemP;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    if (washP <= 0.01) {
        drawLeafStem(
            ctx,
            stem * 0.94,
            pal,
            0.62 * layerA,
            o.ghost ? 0.50 : 0.65,
            -stem * 0.12,
        );
        ctx.restore();
        return;
    }
    ctx.save();
    ctx.translate(o.stemLen, 0);

    const spreadL = o.profile ? -0.54 : -0.92;
    const spreadR = o.profile ? 0.78 : 0.92;
    const lx = Math.cos(spreadL) * s;
    const ly = Math.sin(spreadL) * s;
    const rx = Math.cos(spreadR) * s;
    const ry = Math.sin(spreadR) * s;
    const midX = s * (1 - o.notch);
    const midY = o.profile ? s * 0.08 : 0;

    // 银杏真叶双裂扇缘（两侧略带微波裂）
    const traceFan = () => {
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(lx * 0.5, ly * 0.42, lx, ly);
        ctx.bezierCurveTo(
            s * 0.96,
            ly * 0.94,
            s * 1.09,
            ly * 0.52,
            s * 0.99,
            ly * 0.34,
        );
        ctx.bezierCurveTo(
            s * 1.07,
            ly * 0.22,
            s * 1.04,
            ly * 0.08,
            midX,
            midY,
        );
        ctx.bezierCurveTo(
            s * 1.04,
            ry * 0.08,
            s * 1.07,
            ry * 0.22,
            s * 0.99,
            ry * 0.34,
        );
        ctx.bezierCurveTo(
            s * 1.09,
            ry * 0.52,
            s * 0.96,
            ry * 0.94,
            rx,
            ry,
        );
        ctx.quadraticCurveTo(rx * 0.5, ry * 0.42, 0, 0);
        ctx.closePath();
    };

    // 前景主叶更实、侧陪叶更虚，破除半透明贴片叠压感
    const depthA = o.ghost ? layerA : layerA * (o.profile ? 0.72 : 1.12);

    if (!o.ghost) {
        ctx.save();
        ctx.translate(1.1, 0.8);
        traceFan();
        ctx.fillStyle = pal.fill(o.tint, 0.34 * washP * depthA);
        ctx.fill();
        ctx.restore();
    }

    // 撞水撞色主晕染
    traceFan();
    fillRadialWash(
        ctx,
        s * 0.14,
        0,
        Math.max(1, s * 0.08),
        s * 0.2,
        0,
        Math.max(2, s * 1.15),
        [
            [0, pal.wash(o.tint, 1.45 * washP * depthA)],
            [0.55, pal.fill(o.tint, 1.22 * washP * depthA)],
            [1, pal.fill(o.tint, 0.34 * washP * depthA)],
        ],
    );

    // 叶柄向扇心撞水伴色晕染（金叶透苍翠 / 墨叶边缘泛微金）
    if (!o.ghost) {
        traceFan();
        fillRadialWash(
            ctx,
            o.tint === "ink" ? s * 0.84 : s * 0.12,
            0,
            0.5,
            o.tint === "ink" ? s * 0.74 : s * 0.24,
            0,
            Math.max(2, s * 0.72),
            [
                [
                    0,
                    pal.wash(
                        "sub",
                        (o.tint === "ink" ? 0.44 : 0.65) * washP * depthA,
                    ),
                ],
                [1, pal.fill("sub", 0)],
            ],
        );
    }

    if (!o.ghost && washP > 0.35) {
        strokeWaterline(ctx, o.tint, pal, 1, 0.62 * washP * depthA, s);
        traceFan();
        strokeGongbiOutline(ctx, o.tint, pal, washP * depthA, 0.72);
    }

    // Boneless side-brush splash 2: slightly offset overlapping brushstroke
    if (!o.ghost) {
        ctx.save();
        ctx.rotate(0.065 * Math.sin(o.phase * 2.1 + 0.7));
        ctx.scale(0.92, 0.94);
        traceFan();
        ctx.fillStyle = pal.wash(o.tint, 0.50 * washP * depthA);
        ctx.fill();
        ctx.restore();
    }

    afterWash?.(ctx);

    // 9–11 条极细二叉放射扇脉（柔和淡墨，避免生硬直线放射）
    if (detailP > 0.02) {
        const veins = o.profile ? 6 : 10;
        ctx.strokeStyle = pal.stroke("ink", 0.34 * detailP * depthA);
        ctx.lineCap = "round";
        for (let i = 0; i < veins; i++) {
            const frac = i / (veins - 1);
            const va = lerp(spreadL * 0.80, spreadR * 0.80, frac);
            const rLen = s *
                (0.54 + 0.30 * Math.abs(Math.sin(o.phase + i * 1.1))) * detailP;
            const mx = Math.cos(va + 0.03) * rLen * 0.52;
            const my = Math.sin(va + 0.03) * rLen * 0.52;
            ctx.beginPath();
            ctx.moveTo(1.5, 0);
            ctx.quadraticCurveTo(
                mx,
                my,
                Math.cos(va) * rLen,
                Math.sin(va) * rLen,
            );
            ctx.lineWidth = i % 2 === 0 ? 0.50 : 0.36;
            ctx.stroke();

            if (!o.ghost && i % 2 === 0 && rLen > 14) {
                const forkA = va + (frac < 0.5 ? -0.14 : 0.14);
                ctx.beginPath();
                ctx.moveTo(mx, my);
                ctx.lineTo(
                    Math.cos(forkA) * rLen * 0.94,
                    Math.sin(forkA) * rLen * 0.94,
                );
                ctx.lineWidth = 0.34;
                ctx.stroke();
            }
        }
    }
    ctx.restore();
    drawLeafStem(
        ctx,
        stem * 0.94,
        pal,
        0.62 * layerA,
        o.ghost ? 0.50 : 0.65,
        -stem * 0.12,
    );
    ctx.restore();
}

function pushGinkgo(
    ornaments: BotanicalOrnament[],
    opts: Omit<GinkgoOrnament, "kind" | "push" | "vel">,
): void {
    ornaments.push({ kind: "ginkgo", ...opts, push: 0, vel: 0 });
}

export const ginkgoSpecies: BotanicalSpeciesModule = {
    species: "ginkgo",

    populateEchoOrnaments(
        gen: BotanicalSceneGenContext,
        echo: BranchData,
        echoScale: number,
    ): void {
        const { S, rand, ornaments } = gen;
        const echoLeaves: ReadonlyArray<
            readonly [number, number, number, TintRole, boolean]
        > = [
            [0.42, 0.65, 34, "ink", true],
            [0.72, -0.58, 38, "sub", false],
            [0.98, 0.18, 32, "ink", false],
        ];
        for (const [u, angleOffset, sz, tint, profile] of echoLeaves) {
            pushGinkgo(ornaments, {
                ghost: echo.ghost,
                midground: echo.midground,
                branch: echo,
                idx: branchIndex(echo, u),
                angleOffset,
                size: sz * S * echoScale,
                notch: 0.22,
                stemLen: 12 * S * echoScale,
                tint,
                profile,
                t0: branchTime(echo, u, 0.04),
                t1: branchTime(echo, u, 0.34),
                phase: rand(0, 6.28),
            });
        }
    },

    generateMain(gen: BotanicalSceneGenContext): void {
        const {
            w,
            h,
            S,
            isNarrow,
            isPortraitNarrow,
            archetype,
            solar,
            rng,
            rand,
            portraitX,
            rootX,
            rootY,
            branches,
            ornaments,
        } = gen;
        const ginkgoLeafScale = isPortraitNarrow ? 0.94 : isNarrow ? 0.84 : 1;
        const g0 = isPortraitNarrow
            ? { x: w + 10 * S, y: h * rand(0.090, 0.100) }
            : isNarrow
            ? { x: rootX - 6 * S, y: rootY - 26 * S }
            : { x: rootX - 10 * S, y: rootY - 70 * S };
        const g3 = isPortraitNarrow
            ? { x: portraitX(rand(0.64, 0.70)), y: h * rand(0.155, 0.178) }
            : isNarrow
            ? { x: w - rand(105, 138) * S, y: rootY - rand(195, 225) * S }
            : { x: w - rand(160, 215) * S, y: h - rand(460, 525) * S };
        const ghost = sampleBranch(
            g0,
            isPortraitNarrow
                ? lerpPoint(g0, g3, 0.36, -6 * S, 8 * S)
                : {
                    x: g0.x - (isNarrow ? 28 : 45) * S,
                    y: g0.y - (isNarrow ? 105 : 195) * S,
                },
            isPortraitNarrow
                ? lerpPoint(g0, g3, 0.72, 6 * S, -4 * S)
                : {
                    x: g3.x + (isNarrow ? 42 : 68) * S,
                    y: g3.y + (isNarrow ? 65 : 115) * S,
                },
            g3,
            {
                steps: 28,
                widthStart: (isPortraitNarrow ? 1.8 : isNarrow ? 1.1 : 1.25) *
                    S,
                widthEnd: 0.45 * S,
                t0: 0.08,
                t1: 0.52,
                flexSpan: 1.05,
                phase: 1.8,
                ghost: true,
                wobble: (isPortraitNarrow ? 0.85 : 1.3) * S * ginkgoLeafScale,
            },
            rng,
        );
        branches.push(ghost);
        (isPortraitNarrow ? [0.60, 0.96] : [0.52, 0.78, 1.0]).forEach(
            (u, i) => {
                pushGinkgo(ornaments, {
                    ghost: true,
                    branch: ghost,
                    idx: branchIndex(ghost, u),
                    angleOffset: i % 2 === 0 ? -0.62 : 0.52,
                    size: rand(35, 43) * S * ginkgoLeafScale,
                    notch: rand(0.18, 0.28),
                    stemLen: rand(12, 18) * S * ginkgoLeafScale,
                    tint: i === 2 ? "sub" : "ink",
                    profile: i === 1,
                    t0: branchTime(ghost, u, 0.05),
                    t1: branchTime(ghost, u, 0.34),
                    phase: rand(0, 6.28),
                });
            },
        );

        const mainLen =
            (isNarrow
                ? 250
                : archetype === 1
                ? 635
                : archetype === 2
                ? 545
                : 590) * S;
        const p0 = isPortraitNarrow
            ? { x: w + 14 * S, y: h * rand(0.112, 0.128) }
            : isNarrow
            ? { x: rootX + 4 * S, y: rootY }
            : {
                x: rootX -
                    rand(
                            archetype === 2 ? 78 : 52,
                            archetype === 2 ? 120 : 95,
                        ) * S,
                y: rootY,
            };
        const p3 = isPortraitNarrow
            ? { x: portraitX(rand(0.24, 0.29)), y: h * rand(0.318, 0.342) }
            : isNarrow
            ? { x: w - rand(212, 246) * S, y: rootY - rand(195, 225) * S }
            : {
                x: w -
                    rand(
                            archetype === 1 ? 265 : 300,
                            archetype === 1 ? 335 : 375,
                        ) * S,
                y: h - mainLen * rand(0.75, 0.85),
            };
        const main = isPortraitNarrow
            ? sampleWoodyBranch(
                [
                    { x: w + 14 * S, y: h * rand(0.110, 0.124) },
                    { x: portraitX(rand(0.75, 0.79)), y: h * rand(0.195, 0.215) },
                    { x: portraitX(rand(0.50, 0.55)), y: h * rand(0.300, 0.320) },
                    { x: portraitX(rand(0.24, 0.28)), y: h * rand(0.308, 0.330) },
                ],
                {
                    steps: 42,
                    widthStart: 6.2 * S,
                    widthEnd: 1.05 * S,
                    t0: 0.0,
                    t1: 0.46,
                    flexSpan: 0.95,
                    phase: 0,
                    brushStyle: "woody-gnarl",
                    wobble: 0.95 * S,
                    segCurve: 0.055,
                    forkNodes: [0.30, 0.58],
                },
                rng,
            )
            : sampleBranch(
                p0,
                {
                    x: p0.x - (isNarrow ? rand(24, 48) : rand(42, 84)) * S,
                    y: p0.y - mainLen * 0.34,
                },
                {
                    x: p3.x + (isNarrow ? rand(48, 78) : rand(84, 136)) * S,
                    y: p3.y + mainLen * 0.26,
                },
                p3,
                {
                    steps: 40,
                    widthStart: (isNarrow ? 3.8 : 6.6) * S,
                    widthEnd: 0.70 * S,
                    t0: 0.0,
                    t1: 0.46,
                    flexSpan: 0.95,
                    phase: 0,
                    brushStyle: "woody-gnarl",
                    wobble: 1.4 * S * ginkgoLeafScale,
                },
                rng,
            );
        branches.push(main);

        const subs = isPortraitNarrow
            ? [
                {
                    u: 0.30,
                    dir: -1,
                    len: 0,
                    lift: 0,
                    end: { x: portraitX(rand(0.59, 0.64)), y: h * rand(0.145, 0.165) },
                },
                {
                    u: 0.58,
                    dir: 1,
                    len: 0,
                    lift: 0,
                    end: { x: portraitX(rand(0.46, 0.52)), y: h * rand(0.335, 0.358) },
                },
            ]
            : isNarrow
            ? [
                { u: 0.28, dir: -1, len: 128 * S, lift: 68 * S, end: null },
                { u: 0.48, dir: 1, len: 106 * S, lift: 72 * S, end: null },
                { u: 0.66, dir: -1, len: 96 * S, lift: 52 * S, end: null },
                { u: 0.82, dir: 1, len: 72 * S, lift: 44 * S, end: null },
            ]
            : [
                { u: 0.28, dir: -1, len: 215 * S, lift: 115 * S, end: null },
                { u: 0.48, dir: 1, len: 180 * S, lift: 120 * S, end: null },
                { u: 0.66, dir: -1, len: 168 * S, lift: 85 * S, end: null },
                { u: 0.82, dir: 1, len: 118 * S, lift: 72 * S, end: null },
            ];
        const isLateAutumnGinkgo = solar.termIndex >= 18 ||
            solar.termIndex <= 1;
        const isEarlyAutumnGinkgo = solar.termIndex >= 14 &&
            solar.termIndex <= 17;
        const subTints:
            readonly (readonly [TintRole, TintRole, TintRole, TintRole])[] =
                isLateAutumnGinkgo
                    ? [
                        ["accent", "sub", "accent", "ink"],
                        ["sub", "accent", "accent", "sub"],
                        ["accent", "ink", "accent", "sub"],
                        ["sub", "accent", "ink", "accent"],
                    ]
                    : isEarlyAutumnGinkgo
                    ? [
                        ["accent", "ink", "sub", "ink"],
                        ["sub", "ink", "accent", "ink"],
                        ["ink", "sub", "accent", "ink"],
                        ["sub", "accent", "ink", "sub"],
                    ]
                    : [
                        ["ink", "ink", "sub", "ink"],
                        ["sub", "ink", "ink", "ink"],
                        ["ink", "ink", "accent", "ink"],
                        ["ink", "sub", "ink", "ink"],
                    ];

        subs.forEach((cfg, si) => {
            const bi = branchIndex(main, cfg.u);
            const anc = main.points[bi];
            const ang = anc.angle + cfg.dir * rand(0.42, 0.66);
            const sp0 = { x: anc.x, y: anc.y };
            const sp3 = cfg.end ?? {
                x: anc.x + Math.cos(ang) * cfg.len,
                y: anc.y + Math.sin(ang) * cfg.len - cfg.lift * 0.25,
            };
            const ts = branchTime(main, cfg.u);
            const parentWAtU = lerp(main.widthStart, main.widthEnd, cfg.u);
            const sub = isPortraitNarrow
                ? sampleWoodyBranch(
                    [
                        sp0,
                        cfg.dir < 0
                            ? lerpPoint(sp0, sp3, 0.52, 4 * S, -8 * S)
                            : lerpPoint(sp0, sp3, 0.52, -8 * S, 10 * S),
                        sp3,
                    ],
                    {
                        steps: 24,
                        widthStart: Math.min(
                            2.3 * S,
                            Math.max(0.95 * S, parentWAtU * 0.62),
                        ),
                        widthEnd: 0.90 * S,
                        t0: ts,
                        t1: ts + 0.24,
                        flexSpan: 0.55,
                        phase: 0.7 + si * 0.8,
                        brushStyle: "woody-gnarl",
                        wobble: 0.65 * S,
                        segCurve: 0.05,
                        parentRef: { branch: main, idx: bi },
                    },
                    rng,
                )
                : sampleBranch(
                    sp0,
                    lerpPoint(sp0, sp3, 0.36, cfg.dir * 13 * S, -18 * S),
                    lerpPoint(sp0, sp3, 0.72, 0, -10 * S),
                    sp3,
                    {
                        steps: 24,
                        widthStart: Math.min(
                            (isNarrow ? 1.65 : 2.35) * S,
                            Math.max(0.85 * S, parentWAtU * 0.62),
                        ),
                        widthEnd: 0.52 * S,
                        t0: ts,
                        t1: ts + 0.24,
                        flexSpan: 0.55,
                        phase: 0.7 + si * 0.8,
                        brushStyle: "woody-gnarl",
                        wobble: 1.0 * S,
                        parentRef: { branch: main, idx: bi },
                    },
                    rng,
                );
            branches.push(sub);

            const tSet = subTints[si];
            // 簇内先画 profile 陪叶、再画正面主叶，确保自然前后遮挡；竖屏减少堆叠煎饼
            const clusters: ReadonlyArray<{
                u: number;
                leaves: ReadonlyArray<
                    readonly [number, number, TintRole, boolean]
                >;
            }> = isPortraitNarrow
                ? [
                    {
                        u: 0.58,
                        leaves: [
                            [cfg.dir * 0.28, 30, tSet[1], true],
                            [cfg.dir * 0.74, 38, tSet[0], false],
                        ],
                    },
                    {
                        u: 0.96,
                        leaves: [
                            [0.44, 31, tSet[3], true],
                            [-0.24, 42, tSet[2], false],
                        ],
                    },
                ]
                : [
                    {
                        u: 0.54,
                        leaves: [
                            [cfg.dir * 0.34, 34, tSet[1], true],
                            [cfg.dir * 0.76, 42, tSet[0], false],
                            ...(si === 1 || si === 2
                                ? [[cfg.dir * 0.12, 27, tSet[2], false] as const]
                                : []),
                        ],
                    },
                    {
                        u: 0.96,
                        leaves: [
                            ...(si === 0 || si === 1
                                ? [[0.08, 30, tSet[0], true] as const]
                                : []),
                            [0.42, 37, tSet[3], si % 2 === 0],
                            [-0.22, 46, tSet[2], false],
                        ],
                    },
                ];
            for (const cl of clusters) {
                const lIdx = branchIndex(sub, cl.u);
                const lt = branchTime(sub, cl.u, 0.03);
                cl.leaves.forEach(([aOff, sz, tint, profile], li) => {
                    pushGinkgo(ornaments, {
                        ghost: false,
                        branch: sub,
                        idx: lIdx,
                        angleOffset: aOff + rand(-0.08, 0.08),
                        size: sz * rand(0.92, 1.08) * S * ginkgoLeafScale,
                        notch: rand(0.18, 0.28),
                        stemLen: rand(12, 19) * S * ginkgoLeafScale,
                        tint,
                        profile,
                        t0: lt + li * 0.05,
                        t1: lt + 0.36 + li * 0.05,
                        phase: rand(0, 6.28),
                    });
                });
            }
        });

        // 竖屏主干中段过渡短枝叶 + 1 根细短芽梢破形
        if (isPortraitNarrow) {
            const spurIdx = branchIndex(main, 0.74);
            const spurAnc = main.points[spurIdx];
            const spurEnd = {
                x: spurAnc.x - 18 * S,
                y: spurAnc.y - 16 * S,
            };
            const spurT0 = branchTime(main, 0.74);
            branches.push(sampleBranch(
                { x: spurAnc.x, y: spurAnc.y },
                lerpPoint(spurAnc, spurEnd, 0.42, 2 * S, -3 * S),
                lerpPoint(spurAnc, spurEnd, 0.76, -2 * S, -2 * S),
                spurEnd,
                {
                    steps: 10,
                    widthStart: 1.05 * S,
                    widthEnd: 0.28 * S,
                    t0: spurT0,
                    t1: spurT0 + 0.14,
                    flexSpan: 0.25,
                    phase: 2.6,
                    parentRef: { branch: main, idx: spurIdx },
                },
                rng,
            ));

            // 竖屏主干中段向光侧上方短枝叶（不再垂直倒吊在主干正下方）
            const midAccents: ReadonlyArray<
                readonly [number, number, number, TintRole, boolean]
            > = [
                [0.44, 0.36, 26, isLateAutumnGinkgo ? "sub" : "ink", true],
                [0.46, 0.74, 36, isLateAutumnGinkgo ? "accent" : "sub", false],
                [0.74, 0.52, 29, isLateAutumnGinkgo ? "sub" : "ink", true],
            ];
            midAccents.forEach(([u, angleOffset, sz, tint, profile], li) => {
                const lt = branchTime(main, u, 0.04);
                pushGinkgo(ornaments, {
                    ghost: false,
                    branch: main,
                    idx: branchIndex(main, u),
                    angleOffset,
                    size: sz * rand(0.94, 1.06) * S * ginkgoLeafScale,
                    notch: rand(0.18, 0.26),
                    stemLen: rand(11, 16) * S * ginkgoLeafScale,
                    tint,
                    profile,
                    t0: lt + li * 0.05,
                    t1: lt + 0.34 + li * 0.05,
                    phase: rand(0, 6.28),
                });
            });
        }

        // 银杏短枝簇生（主干中段加厚画眼，桌面端向上抽一枝探空瘦梢）
        if (!isNarrow) {
            const spurIdx = branchIndex(main, 0.62);
            const spurT = branchTime(main, 0.62, 0.05);
            const spurLeafTints: readonly TintRole[] = isLateAutumnGinkgo
                ? ["accent", "sub", "accent"]
                : isEarlyAutumnGinkgo
                ? ["sub", "accent", "ink"]
                : ["ink", "sub", "ink"];
            [-0.72, -0.34, 0.36].forEach((angleOffset, li) => {
                pushGinkgo(ornaments, {
                    ghost: false,
                    branch: main,
                    idx: spurIdx,
                    angleOffset,
                    size: (32 + li * 4) * S,
                    notch: 0.22,
                    stemLen: (13 + li * 2) * S,
                    tint: spurLeafTints[li],
                    profile: li === 1,
                    t0: spurT + li * 0.04,
                    t1: spurT + 0.34 + li * 0.04,
                    phase: rand(0, 6.28),
                });
            });

            const skyIdx = branchIndex(main, 0.76);
            const skyAnc = main.points[skyIdx];
            const skyEnd = {
                x: skyAnc.x - 95 * S,
                y: Math.max(54, skyAnc.y - 165 * S),
            };
            const skyT0 = branchTime(main, 0.76);
            const skyTwig = sampleBranch(
                { x: skyAnc.x, y: skyAnc.y },
                lerpPoint(skyAnc, skyEnd, 0.42, 12 * S, -18 * S),
                lerpPoint(skyAnc, skyEnd, 0.78, -8 * S, 0),
                skyEnd,
                {
                    steps: 18,
                    widthStart: 1.25 * S,
                    widthEnd: 0.32 * S,
                    t0: skyT0,
                    t1: skyT0 + 0.22,
                    flexSpan: 0.65,
                    phase: 3.1,
                    wobble: 0.9 * S,
                    parentRef: { branch: main, idx: skyIdx },
                },
                rng,
            );
            branches.push(skyTwig);
            const skyLeaves: ReadonlyArray<
                readonly [number, number, number, TintRole, boolean]
            > = [
                [0.90, -0.38, 34, "sub", true],
                [1.0, 0.14, 40, isLateAutumnGinkgo ? "accent" : "sub", false],
            ];
            skyLeaves.forEach(([u, angleOffset, sz, tint, profile], li) => {
                pushGinkgo(ornaments, {
                    ghost: false,
                    branch: skyTwig,
                    idx: branchIndex(skyTwig, u),
                    angleOffset,
                    size: sz * S,
                    notch: 0.22,
                    stemLen: 14 * S,
                    tint,
                    profile,
                    t0: skyTwig.t1 - 0.02 + li * 0.04,
                    t1: skyTwig.t1 + 0.28 + li * 0.04,
                    phase: rand(0, 6.28),
                });
            });
        }

        const topLeaves: ReadonlyArray<
            readonly [number, number, number, TintRole, boolean]
        > = [
            [0.93, -0.50, 40, isLateAutumnGinkgo ? "sub" : "ink", true],
            [1.00, 0.08, 45, "accent", false],
        ];
        topLeaves.forEach(([u, angleOffset, sz, tint, profile], li) => {
            pushGinkgo(ornaments, {
                ghost: false,
                branch: main,
                idx: branchIndex(main, u),
                angleOffset,
                size: sz * S * ginkgoLeafScale,
                notch: rand(0.18, 0.28),
                stemLen: rand(13, 19) * S * ginkgoLeafScale,
                tint,
                profile,
                t0: main.t1 - 0.04 + li * 0.06,
                t1: main.t1 + 0.34 + li * 0.06,
                phase: rand(0, 6.28),
            });
        });
    },

    buildAnchors(
        gen: BotanicalSceneGenContext,
        fgBranches: readonly BranchData[],
        fireflies: readonly FireflySeed[],
    ): {
        visitorAnchor: BotanicalVisitorAnchor | null;
        rewardAnchor: BotanicalRewardAnchor | null;
    } {
        const { S, branches, ornaments } = gen;
        const fgGinkgo = ornaments.filter(
            (o): o is GinkgoOrnament =>
                o.kind === "ginkgo" && !o.ghost && !o.midground,
        );
        const openGinkgo = fgGinkgo.filter((o) => !o.profile);
        const leafPool = openGinkgo.length ? openGinkgo : fgGinkgo;
        const leafOrn = leafPool[leafPool.length - 1] ?? leafPool[0];
        const perchBranch = leafOrn?.branch ?? fgBranches[0] ?? branches[0];
        const mainBranch = fgBranches[0] ?? branches[0];
        const perches: Array<{
            readonly branch: BranchData;
            readonly idx: number;
            readonly angleOffset: number;
            readonly leafSize: number;
            readonly ornament?: BotanicalOrnament;
        }> = [];
        const seenBranches = new Set<BranchData>();
        for (const o of leafPool) {
            if (perches.length >= 3) break;
            if (seenBranches.has(o.branch) && leafPool.length > 3) continue;
            seenBranches.add(o.branch);
            perches.push({
                branch: o.branch,
                idx: o.idx,
                angleOffset: o.angleOffset,
                leafSize: o.size + o.stemLen,
                ornament: o,
            });
        }
        if (perches.length < 2) {
            for (const o of leafPool) {
                if (perches.length >= 2) break;
                if (perches.some((p) => p.ornament === o)) continue;
                perches.push({
                    branch: o.branch,
                    idx: o.idx,
                    angleOffset: o.angleOffset,
                    leafSize: o.size + o.stemLen,
                    ornament: o,
                });
            }
        }
        return {
            visitorAnchor: {
                kind: "butterfly",
                branch: perchBranch,
                idx: leafOrn?.idx ??
                    Math.max(1, branchIndex(perchBranch, 0.72)),
                angleOffset: leafOrn?.angleOffset ?? 0.2,
                leafSize: leafOrn ? leafOrn.size + leafOrn.stemLen : 46 * S,
                perches: perches.length ? perches : undefined,
                fireflies,
            },
            rewardAnchor: {
                kind: "ginkgo",
                branch: mainBranch,
                idx: Math.max(1, mainBranch.points.length - 1),
                budIndices: [],
            },
        };
    },

    drawOrnament(ctx, o, wx, wy, angle, op, pal, layerA, afterWash): void {
        if (o.kind !== "ginkgo") return;
        drawGinkgoLeaf(ctx, wx, wy, angle, o, op, pal, layerA, afterWash);
    },

    traceDrifterPath(ctx: CanvasRenderingContext2D, size: number): void {
        const s = size * 1.15;
        ctx.beginPath();
        ctx.moveTo(-s * 0.35, 0);
        ctx.lineTo(s * 0.6, -s * 0.52);
        ctx.quadraticCurveTo(s * 0.85, 0, s * 0.6, s * 0.52);
        ctx.closePath();
    },

    drawReward(ctx, scene, reward, tipPt, bloomP, pal): void {
        const s = scene.scale;
        for (const angleOffset of [-0.42, 0.36]) {
            drawGinkgoLeaf(
                ctx,
                tipPt.x,
                tipPt.y,
                tipPt.angle + angleOffset,
                {
                    kind: "ginkgo",
                    branch: reward.branch,
                    idx: reward.idx,
                    ghost: false,
                    t0: 0,
                    t1: 1,
                    phase: 1.2,
                    angleOffset,
                    tint: "accent",
                    profile: angleOffset > 0,
                    push: 0,
                    vel: 0,
                    size: 26 * s * bloomP,
                    notch: 0.22,
                    stemLen: 10 * s,
                },
                bloomP,
                pal,
                1.0,
            );
        }
    },
};
