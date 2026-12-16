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
    MapleLeafOrnament,
    TintRole,
} from "../types.ts";

interface MapleLobeSpec {
    readonly angle: number;
    readonly len: number;
    readonly halfWidth: number;
    readonly bend: number;
}

function buildMapleLobes(
    size: number,
    profile: boolean,
    phase: number,
): readonly MapleLobeSpec[] {
    const jitter = (k: number) => 1 + Math.sin(phase * 1.9 + k * 2.3) * 0.045;
    if (profile) {
        return [
            {
                angle: -0.68,
                len: size * 0.74 * jitter(0),
                halfWidth: size * 0.162,
                bend: -0.05,
            },
            {
                angle: -0.02,
                len: size * 1.0 * jitter(1),
                halfWidth: size * 0.195,
                bend: 0.03,
            },
            {
                angle: 0.64,
                len: size * 0.68 * jitter(2),
                halfWidth: size * 0.154,
                bend: 0.06,
            },
        ];
    }
    return [
        {
            angle: -1.46,
            len: size * 0.50 * jitter(0),
            halfWidth: size * 0.128,
            bend: -0.06,
        },
        {
            angle: -0.74,
            len: size * 0.82 * jitter(1),
            halfWidth: size * 0.172,
            bend: -0.04,
        },
        {
            angle: 0.0,
            len: size * 1.0 * jitter(2),
            halfWidth: size * 0.195,
            bend: 0.02,
        },
        {
            angle: 0.74,
            len: size * 0.80 * jitter(3),
            halfWidth: size * 0.168,
            bend: 0.04,
        },
        {
            angle: 1.46,
            len: size * 0.48 * jitter(4),
            halfWidth: size * 0.125,
            bend: 0.06,
        },
    ];
}

function drawMapleLeaf(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    o: MapleLeafOrnament,
    p: number,
    pal: BotanicalPalette,
    layerA: number,
    afterWash?: (ctx: CanvasRenderingContext2D) => void,
): void {
    const stemP = easeOutCubic(clamp(p / 0.24, 0, 1));
    const washP = easeOutCubic(clamp((p - 0.14) / 0.58, 0, 1));
    const detailP = easeOutCubic(clamp((p - 0.44) / 0.56, 0, 1));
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
            0.58 * layerA,
            o.ghost ? 0.48 : 0.62,
            -stem * 0.10,
        );
        ctx.restore();
        return;
    }

    ctx.save();
    ctx.translate(o.stemLen, 0);
    ctx.rotate(o.rotation);
    if (o.profile) {
        ctx.scale(1.0, 0.86);
    }

    const lobes = buildMapleLobes(s, o.profile, o.phase);
    const sinusR = s * 0.24;

    // 宋画没骨鸡爪槭：纯书法贝塞尔五裂/三裂，无锯齿噪点
    const traceMaple = () => {
        ctx.beginPath();
        const first = lobes[0];
        const startAng = first.angle - 0.34;
        ctx.moveTo(
            Math.cos(startAng) * s * 0.08,
            Math.sin(startAng) * s * 0.08,
        );
        for (let i = 0; i < lobes.length; i++) {
            const lobe = lobes[i];
            const tipAng = lobe.angle + lobe.bend;
            const tx = Math.cos(tipAng) * lobe.len;
            const ty = Math.sin(tipAng) * lobe.len;
            const nx = -Math.sin(lobe.angle);
            const ny = Math.cos(lobe.angle);
            const mid1X = Math.cos(lobe.angle) * lobe.len * 0.44;
            const mid1Y = Math.sin(lobe.angle) * lobe.len * 0.44;
            const mid2X = Math.cos(tipAng) * lobe.len * 0.78;
            const mid2Y = Math.sin(tipAng) * lobe.len * 0.78;

            // Left flank from sinus to graceful pointed tip
            ctx.bezierCurveTo(
                mid1X - nx * lobe.halfWidth * 1.04,
                mid1Y - ny * lobe.halfWidth * 1.04,
                mid2X - nx * lobe.halfWidth * 0.42,
                mid2Y - ny * lobe.halfWidth * 0.42,
                tx,
                ty,
            );

            // Right flank from tip down to next sinus or base
            if (i < lobes.length - 1) {
                const next = lobes[i + 1];
                const midAng = (lobe.angle + next.angle) * 0.5;
                const sx = Math.cos(midAng) * sinusR;
                const sy = Math.sin(midAng) * sinusR;
                ctx.bezierCurveTo(
                    mid2X + nx * lobe.halfWidth * 0.42,
                    mid2Y + ny * lobe.halfWidth * 0.42,
                    mid1X + nx * lobe.halfWidth * 1.04,
                    mid1Y + ny * lobe.halfWidth * 1.04,
                    sx,
                    sy,
                );
            } else {
                const endAng = lobe.angle + 0.34;
                ctx.bezierCurveTo(
                    mid2X + nx * lobe.halfWidth * 0.42,
                    mid2Y + ny * lobe.halfWidth * 0.42,
                    mid1X + nx * lobe.halfWidth * 1.04,
                    mid1Y + ny * lobe.halfWidth * 1.04,
                    Math.cos(endAng) * s * 0.08,
                    Math.sin(endAng) * s * 0.08,
                );
            }
        }
        ctx.quadraticCurveTo(
            -s * 0.04,
            0,
            Math.cos(startAng) * s * 0.08,
            Math.sin(startAng) * s * 0.08,
        );
        ctx.closePath();
    };

    const depthA = o.ghost ? layerA : layerA * (o.profile ? 0.72 : 1.12);

    // 1. 宣纸渗化淡底晕
    if (!o.ghost) {
        ctx.save();
        ctx.translate(1.0, 0.7);
        traceMaple();
        ctx.fillStyle = pal.fill(o.tint, 0.32 * washP * depthA);
        ctx.fill();
        ctx.restore();
    }

    // 2. 撞水主晕染（叶心温润沉着，裂梢轻化入宣纸）
    traceMaple();
    fillRadialWash(
        ctx,
        s * 0.08,
        0,
        Math.max(1, s * 0.05),
        s * 0.16,
        0,
        Math.max(2, s * 1.12),
        [
            [0, pal.wash(o.tint, 1.45 * washP * depthA)],
            [0.52, pal.fill(o.tint, 1.20 * washP * depthA)],
            [1, pal.fill(o.tint, 0.34 * washP * depthA)],
        ],
    );

    // 3. 克制伴色撞水（红叶心透浅琥珀 / 墨叶梢微泛暖意）
    if (!o.ghost) {
        traceMaple();
        fillRadialWash(
            ctx,
            o.tint === "ink" ? s * 0.62 : s * 0.08,
            0,
            0.5,
            o.tint === "ink" ? s * 0.56 : s * 0.18,
            0,
            Math.max(2, s * 0.68),
            [
                [
                    0,
                    pal.wash(
                        "sub",
                        (o.tint === "ink" ? 0.42 : 0.64) * washP * layerA,
                    ),
                ],
                [1, pal.fill("sub", 0)],
            ],
        );
    }

    // 4. 水渍边 + 工笔细廓 + 没骨错位副笔触
    if (!o.ghost && washP > 0.35) {
        strokeWaterline(ctx, o.tint, pal, 1, 0.60 * washP * layerA, s);
        traceMaple();
        strokeGongbiOutline(ctx, o.tint, pal, washP * layerA, 0.68);
    }

    if (!o.ghost) {
        ctx.save();
        ctx.rotate(0.055 * Math.sin(o.phase * 2.1 + 0.6));
        ctx.scale(0.92, 0.94);
        traceMaple();
        ctx.fillStyle = pal.wash(o.tint, 0.48 * washP * layerA);
        ctx.fill();
        ctx.restore();
    }

    afterWash?.(ctx);

    // 5. 极细掌状墨脉
    if (detailP > 0.02) {
        ctx.strokeStyle = pal.stroke("ink", 0.44 * detailP * layerA);
        ctx.lineCap = "round";
        for (let i = 0; i < lobes.length; i++) {
            const lobe = lobes[i];
            const tipAng = lobe.angle + lobe.bend;
            const vLen = lobe.len * 0.78 * detailP;
            const mx = Math.cos(lobe.angle) * vLen * 0.52;
            const my = Math.sin(lobe.angle) * vLen * 0.52;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.quadraticCurveTo(
                mx,
                my,
                Math.cos(tipAng) * vLen,
                Math.sin(tipAng) * vLen,
            );
            ctx.lineWidth = i === Math.floor(lobes.length / 2) ? 0.48 : 0.36;
            ctx.stroke();
        }
    }

    ctx.restore();
    drawLeafStem(
        ctx,
        stem * 0.94,
        pal,
        0.58 * layerA,
        o.ghost ? 0.48 : 0.62,
        -stem * 0.10,
    );
    ctx.restore();
}

function pushMapleLeaf(
    ornaments: BotanicalOrnament[],
    opts: Omit<MapleLeafOrnament, "kind" | "push" | "vel">,
): void {
    ornaments.push({ kind: "mapleLeaf", ...opts, push: 0, vel: 0 });
}

export const mapleSpecies: BotanicalSpeciesModule = {
    species: "maple",

    populateEchoOrnaments(
        gen: BotanicalSceneGenContext,
        echo: BranchData,
        echoScale: number,
    ): void {
        const { S, rand, ornaments } = gen;
        const echoLeaves: ReadonlyArray<
            readonly [number, number, number, TintRole, boolean]
        > = [
            [0.44, 0.68, 28, "ink", true],
            [0.74, -0.52, 32, "sub", false],
            [0.98, 0.16, 26, "ink", false],
        ];
        for (const [u, angleOffset, sz, tint, profile] of echoLeaves) {
            pushMapleLeaf(ornaments, {
                ghost: echo.ghost,
                midground: echo.midground,
                branch: echo,
                idx: branchIndex(echo, u),
                angleOffset,
                size: sz * S * echoScale,
                stemLen: 11 * S * echoScale,
                rotation: rand(-0.18, 0.18),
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
        const leafScale = isPortraitNarrow ? 0.92 : isNarrow ? 0.82 : 1;

        // 远景淡墨虚枝
        const g0 = isPortraitNarrow
            ? { x: w + 10 * S, y: h * rand(0.090, 0.100) }
            : isNarrow
            ? { x: rootX - 6 * S, y: rootY - 24 * S }
            : { x: rootX - 14 * S, y: rootY - 64 * S };
        const g3 = isPortraitNarrow
            ? { x: portraitX(rand(0.64, 0.70)), y: h * rand(0.155, 0.178) }
            : isNarrow
            ? { x: w - rand(110, 140) * S, y: rootY - rand(185, 212) * S }
            : { x: w - rand(170, 220) * S, y: h - rand(420, 475) * S };
        const ghost = sampleBranch(
            g0,
            isPortraitNarrow
                ? lerpPoint(g0, g3, 0.36, -6 * S, 8 * S)
                : {
                    x: g0.x - (isNarrow ? 26 : 44) * S,
                    y: g0.y - (isNarrow ? 98 : 175) * S,
                },
            isPortraitNarrow
                ? lerpPoint(g0, g3, 0.72, 6 * S, -4 * S)
                : {
                    x: g3.x + (isNarrow ? 40 : 64) * S,
                    y: g3.y + (isNarrow ? 58 : 102) * S,
                },
            g3,
            {
                steps: 26,
                widthStart: (isPortraitNarrow ? 1.8 : isNarrow ? 1.05 : 1.2) *
                    S,
                widthEnd: 0.42 * S,
                t0: 0.08,
                t1: 0.50,
                flexSpan: 1.0,
                phase: 1.7,
                ghost: true,
                wobble: (isPortraitNarrow ? 0.8 : 1.2) * S * leafScale,
            },
            rng,
        );
        branches.push(ghost);
        (isPortraitNarrow ? [0.60, 0.96] : [0.54, 0.80, 1.0]).forEach(
            (u, i) => {
                pushMapleLeaf(ornaments, {
                    ghost: true,
                    branch: ghost,
                    idx: branchIndex(ghost, u),
                    angleOffset: i % 2 === 0 ? -0.58 : 0.48,
                    size: rand(29, 36) * S * leafScale,
                    stemLen: rand(10, 15) * S * leafScale,
                    rotation: rand(-0.22, 0.22),
                    tint: i === 2 ? "sub" : "ink",
                    profile: i === 1,
                    t0: branchTime(ghost, u, 0.05),
                    t1: branchTime(ghost, u, 0.34),
                    phase: rand(0, 6.28),
                });
            },
        );

        // 主干：优雅斜上横展的纯墨瘦劲枫枝
        const mainHeight =
            (isNarrow
                ? 202
                : archetype === 1
                ? 485
                : archetype === 2
                ? 430
                : 460) * S;
        const p0 = isPortraitNarrow
            ? { x: w + 14 * S, y: h * rand(0.110, 0.126) }
            : isNarrow
            ? { x: rootX + 4 * S, y: rootY }
            : {
                x: rootX -
                    rand(
                            archetype === 2 ? 72 : 48,
                            archetype === 2 ? 105 : 82,
                        ) * S,
                y: rootY,
            };
        const p3 = isPortraitNarrow
            ? { x: portraitX(rand(0.63, 0.68)), y: h * rand(0.238, 0.260) }
            : isNarrow
            ? { x: w - rand(214, 246) * S, y: rootY - rand(188, 212) * S }
            : {
                x: w -
                    rand(
                            archetype === 1 ? 325 : 355,
                            archetype === 1 ? 380 : 415,
                        ) * S,
                y: h - mainHeight,
            };
        const main = sampleBranch(
            p0,
            isPortraitNarrow
                ? lerpPoint(p0, p3, 0.36, 12 * S, 18 * S)
                : {
                    x: p0.x - (isNarrow ? rand(18, 34) : rand(20, 36)) * S,
                    y: p0.y - mainHeight * 0.36,
                },
            isPortraitNarrow
                ? lerpPoint(p0, p3, 0.72, 16 * S, 10 * S)
                : {
                    x: p3.x + (isNarrow ? rand(64, 92) : rand(135, 168)) * S,
                    y: p3.y + mainHeight * 0.24,
                },
            p3,
            {
                steps: isPortraitNarrow ? 22 : 40,
                widthStart: (isPortraitNarrow ? 5.8 : isNarrow ? 3.5 : 6.2) * S,
                widthEnd: (isPortraitNarrow ? 3.1 : 0.68) * S,
                t0: 0.0,
                t1: isPortraitNarrow ? 0.26 : 0.46,
                flexSpan: isPortraitNarrow ? 0.56 : 0.92,
                phase: 0,
                brushStyle: "woody-gnarl",
                wobble: (isPortraitNarrow ? 0.85 : 1.65) * S * leafScale,
                hasContinuation: isPortraitNarrow,
            },
            rng,
        );
        branches.push(main);

        // 竖屏主干第二段：在膝关节折笔转横，带中段肘折向左舒展收梢（标记续接段消除黑豆焊点）
        let foreMain: BranchData | null = null;
        if (isPortraitNarrow) {
            const kneeIdx = main.points.length - 1;
            const kneePt = main.points[kneeIdx];
            const elbow2 = {
                x: portraitX(rand(0.42, 0.47)),
                y: h * rand(0.296, 0.318),
            };
            const tip = { x: portraitX(rand(0.22, 0.27)), y: h * rand(0.305, 0.330) };
            foreMain = sampleWoodyBranch(
                [{ x: kneePt.x, y: kneePt.y }, elbow2, tip],
                {
                    steps: 28,
                    widthStart: 3.1 * S,
                    widthEnd: 1.0 * S,
                    t0: 0.25,
                    t1: 0.50,
                    flexSpan: 0.92,
                    phase: 0.35,
                    brushStyle: "woody-gnarl",
                    wobble: 0.9 * S,
                    segCurve: 0.055,
                    forkNodes: [0.20, 0.56],
                    parentRef: { branch: main, idx: kneeIdx },
                    isContinuation: true,
                },
                rng,
            );
            branches.push(foreMain);
        }
        const tipBranch = foreMain ?? main;

        // 节气墨红律动：墨叶托底 + 秋红点染（复刻银杏高级留白与空气感）
        const isDeepAutumn = solar.termIndex >= 18 || solar.termIndex <= 1;
        const isMidAutumn = solar.termIndex >= 14 && solar.termIndex <= 17;
        const subTints: readonly (readonly [TintRole, TintRole, TintRole])[] =
            isDeepAutumn
                ? [
                    ["accent", "ink", "sub"],
                    ["ink", "accent", "accent"],
                    ["sub", "accent", "ink"],
                ]
                : isMidAutumn
                ? [
                    ["ink", "accent", "sub"],
                    ["sub", "ink", "accent"],
                    ["accent", "ink", "sub"],
                ]
                : [
                    ["ink", "sub", "ink"],
                    ["sub", "accent", "ink"],
                    ["ink", "accent", "sub"],
                ];

        const subs: ReadonlyArray<{
            host?: BranchData;
            u: number;
            dir: number;
            len: number;
            lift: number;
            flat: boolean;
            end: { x: number; y: number } | null;
        }> = isPortraitNarrow
            ? [
                {
                    host: main,
                    u: 0.54,
                    dir: -1,
                    len: 0,
                    lift: 0,
                    flat: false,
                    end: { x: portraitX(rand(0.58, 0.64)), y: h * rand(0.142, 0.162) },
                },
                {
                    host: tipBranch,
                    u: 0.20,
                    dir: 1,
                    len: 0,
                    lift: 0,
                    flat: false,
                    end: { x: portraitX(rand(0.40, 0.46)), y: h * rand(0.338, 0.362) },
                },
            ]
            : isNarrow
            ? [
                {
                    u: 0.36,
                    dir: -1,
                    len: 112 * S,
                    lift: 22 * S,
                    flat: true,
                    end: null,
                },
                {
                    u: 0.62,
                    dir: 1,
                    len: 88 * S,
                    lift: 56 * S,
                    flat: false,
                    end: null,
                },
            ]
            : [
                {
                    u: 0.36,
                    dir: -1,
                    len: 185 * S,
                    lift: 22 * S,
                    flat: true,
                    end: null,
                },
                {
                    u: 0.56,
                    dir: 1,
                    len: 152 * S,
                    lift: 98 * S,
                    flat: false,
                    end: null,
                },
                {
                    u: 0.78,
                    dir: -1,
                    len: 118 * S,
                    lift: 68 * S,
                    flat: false,
                    end: null,
                },
            ];

        subs.forEach((cfg, si) => {
            const host = cfg.host ?? main;
            const bi = branchIndex(host, cfg.u);
            const anc = host.points[bi];
            const ang = cfg.flat
                ? Math.PI + rand(0.08, 0.18)
                : anc.angle + cfg.dir * rand(0.42, 0.62);
            const sp0 = { x: anc.x, y: anc.y };
            const sp3 = cfg.end ?? {
                x: anc.x + Math.cos(ang) * cfg.len,
                y: Math.max(
                    h * 0.34,
                    anc.y + Math.sin(ang) * cfg.len - cfg.lift * 0.18,
                ),
            };
            const ts = branchTime(host, cfg.u);
            const parentWAtU = lerp(host.widthStart, host.widthEnd, cfg.u);
            const baseSubW = (isNarrow ? 1.65 : cfg.flat ? 2.55 : 2.15) * S;
            const sub = isPortraitNarrow
                ? sampleWoodyBranch(
                    [
                        sp0,
                        cfg.dir < 0
                            ? lerpPoint(sp0, sp3, 0.50, 4 * S, -8 * S)
                            : lerpPoint(sp0, sp3, 0.52, -10 * S, 8 * S),
                        sp3,
                    ],
                    {
                        steps: 22,
                        widthStart: Math.min(
                            2.2 * S,
                            Math.max(0.90 * S, parentWAtU * 0.64),
                        ),
                        widthEnd: 0.88 * S,
                        t0: ts,
                        t1: ts + 0.24,
                        flexSpan: 0.54,
                        phase: 0.8 + si * 0.9,
                        brushStyle: "woody-gnarl",
                        wobble: 0.62 * S,
                        segCurve: 0.05,
                        parentRef: { branch: host, idx: bi },
                    },
                    rng,
                )
                : sampleBranch(
                    sp0,
                    lerpPoint(
                        sp0,
                        sp3,
                        0.38,
                        cfg.flat ? 0 : cfg.dir * 12 * S,
                        cfg.flat ? -6 * S : -14 * S,
                    ),
                    lerpPoint(sp0, sp3, 0.74, 0, -5 * S),
                    sp3,
                    {
                        steps: 22,
                        widthStart: Math.min(
                            baseSubW,
                            Math.max(0.80 * S, parentWAtU * 0.64),
                        ),
                        widthEnd: 0.48 * S,
                        t0: ts,
                        t1: ts + 0.24,
                        flexSpan: 0.54,
                        phase: 0.8 + si * 0.9,
                        brushStyle: "woody-gnarl",
                        wobble: 0.95 * S,
                        parentRef: { branch: host, idx: bi },
                    },
                    rng,
                );
            branches.push(sub);

            const tSet = subTints[si % subTints.length];
            // 先画 profile 陪叶、后画正面主叶，消除后叶黑柄透穿主叶
            const clusters: ReadonlyArray<{
                u: number;
                leaves: ReadonlyArray<
                    readonly [number, number, TintRole, boolean]
                >;
            }> = [
                {
                    u: cfg.flat ? 0.66 : 0.54,
                    leaves: isPortraitNarrow
                        ? [
                            [cfg.dir * 0.24, 28, tSet[1], true],
                            [cfg.dir * 0.74, 42, tSet[0], false],
                        ]
                        : [
                            [cfg.dir * 0.28, 33, tSet[1], true],
                            [cfg.dir * 0.72, 41, tSet[0], false],
                            ...(si === 1 && !isNarrow
                                ? [[cfg.dir * 0.04, 30, "ink", false] as const]
                                : []),
                        ],
                },
                {
                    u: 0.96,
                    leaves: isPortraitNarrow
                        ? [
                            [0.06, 22, "ink", true],
                            [0.46, 30, tSet[0], true],
                            [-0.26, 44, tSet[2], false],
                        ]
                        : [
                            ...(!isNarrow && (si === 0 || si === 2)
                                ? [[0.08, 32, "ink", true] as const]
                                : []),
                            [0.44, 38, tSet[0], si % 2 === 0],
                            [-0.24, 46, tSet[2], false],
                        ],
                },
            ];
            for (const cl of clusters) {
                const lIdx = branchIndex(sub, cl.u);
                const lt = branchTime(sub, cl.u, 0.03);
                cl.leaves.forEach(([aOff, sz, tint, profile], li) => {
                    pushMapleLeaf(ornaments, {
                        ghost: false,
                        branch: sub,
                        idx: lIdx,
                        angleOffset: aOff + rand(-0.08, 0.08),
                        size: sz * rand(0.92, 1.08) * S * leafScale,
                        stemLen: rand(11, 17) * S * leafScale,
                        rotation: rand(-0.22, 0.22),
                        tint,
                        profile,
                        t0: lt + li * 0.05,
                        t1: lt + 0.36 + li * 0.05,
                        phase: rand(0, 6.28),
                    });
                });
            }
        });

        // 竖屏横枝中段过渡簇 + 1 根探空瘦梢破形
        if (isPortraitNarrow) {
            const shootIdx = branchIndex(tipBranch, 0.68);
            const shootAnc = tipBranch.points[shootIdx];
            const shootEnd = {
                x: shootAnc.x - 16 * S,
                y: shootAnc.y - 22 * S,
            };
            const shootT0 = branchTime(tipBranch, 0.68);
            const shoot = sampleBranch(
                { x: shootAnc.x, y: shootAnc.y },
                lerpPoint(shootAnc, shootEnd, 0.42, 3 * S, -4 * S),
                lerpPoint(shootAnc, shootEnd, 0.76, -2 * S, -3 * S),
                shootEnd,
                {
                    steps: 10,
                    widthStart: 1.0 * S,
                    widthEnd: 0.28 * S,
                    t0: shootT0,
                    t1: shootT0 + 0.14,
                    flexSpan: 0.35,
                    phase: 2.9,
                    parentRef: { branch: tipBranch, idx: shootIdx },
                },
                rng,
            );
            branches.push(shoot);
            pushMapleLeaf(ornaments, {
                ghost: false,
                branch: shoot,
                idx: shoot.points.length - 1,
                angleOffset: -0.18,
                size: 21 * S * leafScale,
                stemLen: 7 * S * leafScale,
                rotation: rand(-0.15, 0.15),
                tint: isDeepAutumn ? "accent" : "sub",
                profile: true,
                t0: shoot.t1 - 0.02,
                t1: shoot.t1 + 0.28,
                phase: rand(0, 6.28),
            });

            const midIdx = branchIndex(tipBranch, 0.48);
            const midT = branchTime(tipBranch, 0.48, 0.04);
            const midLeaves: ReadonlyArray<
                readonly [number, number, TintRole, boolean]
            > = [
                [-0.68, 38, isDeepAutumn ? "accent" : "ink", false],
                [0.38, 24, isDeepAutumn ? "sub" : "accent", true],
            ];
            midLeaves.forEach(([angleOffset, sz, tint, profile], li) => {
                pushMapleLeaf(ornaments, {
                    ghost: false,
                    branch: tipBranch,
                    idx: midIdx,
                    angleOffset,
                    size: sz * rand(0.94, 1.06) * S * leafScale,
                    stemLen: rand(10, 15) * S * leafScale,
                    rotation: rand(-0.20, 0.20),
                    tint,
                    profile,
                    t0: midT + li * 0.05,
                    t1: midT + 0.34 + li * 0.05,
                    phase: rand(0, 6.28),
                });
            });
        }

        // 主干中段短簇（桌面端画眼）
        if (!isNarrow) {
            const spurIdx = branchIndex(main, 0.64);
            const spurT = branchTime(main, 0.64, 0.05);
            const spurTints: readonly TintRole[] = isDeepAutumn
                ? ["accent", "ink", "sub"]
                : ["ink", "accent", "sub"];
            [-0.72, -0.26, 0.42].forEach((angleOffset, li) => {
                pushMapleLeaf(ornaments, {
                    ghost: false,
                    branch: main,
                    idx: spurIdx,
                    angleOffset,
                    size: (31 + li * 4) * S,
                    stemLen: (12 + li * 2) * S,
                    rotation: rand(-0.20, 0.20),
                    tint: spurTints[li],
                    profile: li === 1,
                    t0: spurT + li * 0.04,
                    t1: spurT + 0.34 + li * 0.04,
                    phase: rand(0, 6.28),
                });
            });
        }

        // 主干梢头两片收笔叶
        const topLeaves: ReadonlyArray<
            readonly [number, number, number, TintRole, boolean]
        > = [
            [0.92, -0.48, 39, isDeepAutumn ? "sub" : "ink", true],
            [1.0, 0.12, 47, "accent", false],
        ];
        topLeaves.forEach(([u, angleOffset, sz, tint, profile], li) => {
            pushMapleLeaf(ornaments, {
                ghost: false,
                branch: tipBranch,
                idx: branchIndex(tipBranch, u),
                angleOffset,
                size: sz * S * leafScale,
                stemLen: rand(12, 17) * S * leafScale,
                rotation: rand(-0.18, 0.18),
                tint,
                profile,
                t0: tipBranch.t1 - 0.04 + li * 0.06,
                t1: tipBranch.t1 + 0.34 + li * 0.06,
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
        const mainBranch = fgBranches[0] ?? gen.branches[0];
        const perchBranch = fgBranches[1] ?? mainBranch;
        const primaryIdx = Math.max(
            2,
            branchIndex(
                perchBranch,
                perchBranch === mainBranch ? 0.78 : 0.88,
            ),
        );
        const perches: Array<{ readonly branch: BranchData; readonly idx: number }> =
            [{ branch: perchBranch, idx: primaryIdx }];
        const altBranch = fgBranches[2];
        if (altBranch && altBranch !== perchBranch) {
            perches.push({
                branch: altBranch,
                idx: Math.max(2, branchIndex(altBranch, 0.84)),
            });
        }
        if (mainBranch !== perchBranch) {
            perches.push({
                branch: mainBranch,
                idx: Math.max(2, branchIndex(mainBranch, 0.78)),
            });
        }
        return {
            visitorAnchor: {
                kind: "dragonfly",
                branch: perchBranch,
                idx: primaryIdx,
                perches,
                fireflies,
            },
            rewardAnchor: {
                kind: "maple",
                branch: mainBranch,
                idx: Math.max(1, mainBranch.points.length - 1),
                budIndices: [],
            },
        };
    },

    drawOrnament(ctx, o, wx, wy, angle, op, pal, layerA, afterWash): void {
        if (o.kind !== "mapleLeaf") return;
        drawMapleLeaf(ctx, wx, wy, angle, o, op, pal, layerA, afterWash);
    },

    traceDrifterPath(ctx: CanvasRenderingContext2D, size: number): void {
        const s = size * 1.15;
        ctx.beginPath();
        ctx.moveTo(-s * 0.45, 0);
        ctx.lineTo(0, -s * 0.56);
        ctx.lineTo(s * 0.25, -s * 0.14);
        ctx.lineTo(s * 0.72, 0);
        ctx.lineTo(s * 0.25, s * 0.14);
        ctx.lineTo(0, s * 0.56);
        ctx.closePath();
    },

    drawReward(ctx, scene, reward, tipPt, bloomP, pal): void {
        const s = scene.scale;
        for (const angleOffset of [-0.46, 0.34]) {
            drawMapleLeaf(
                ctx,
                tipPt.x,
                tipPt.y,
                tipPt.angle + angleOffset,
                {
                    kind: "mapleLeaf",
                    branch: reward.branch,
                    idx: reward.idx,
                    ghost: false,
                    t0: 0,
                    t1: 1,
                    phase: 1.5,
                    angleOffset,
                    tint: "accent",
                    profile: angleOffset > 0,
                    push: 0,
                    vel: 0,
                    size: 24 * s * bloomP,
                    stemLen: 9 * s,
                    rotation: angleOffset * 0.2,
                },
                bloomP,
                pal,
                1.0,
            );
        }
    },
};
