import { resolveSolarTerm } from "../solar-terms.ts";
import { drawAtmosphericStage } from "./atmosphere.ts";
import {
    drawCachedAtmosphere,
    drawCachedOrnament,
    drawCachedRocks,
    syncBotanicalCache,
} from "./cache.ts";
import {
    applyWorkspaceClearance,
    clamp,
    computeBranchWorldPoints,
    createBounds,
    easeOutCubic,
    evalDewOrnamentTipLocal,
    evalGustEnvelope,
    expandBounds,
    hashString,
    mirrorSceneGeometryToLeft,
    mulberry32,
    resolveBotanicalArchetype,
    sampleBranch,
    stepBotanicalWindSpring,
    triggerBotanicalGust,
} from "./physics.ts";
import { drawRockBase, drawTaperedBranch, fillRadialWash } from "./strokes.ts";
import type {
    BotanicalArchetype,
    BotanicalDockInsets,
    BotanicalOrnament,
    BotanicalPointerState,
    BotanicalRenderParams,
    BotanicalRuntimeState,
    BotanicalScene,
    BotanicalSceneBounds,
    BotanicalSceneGenContext,
    BotanicalSpeciesModule,
    BranchData,
    FireflySeed,
    GenerateBotanicalSceneOptions,
    RockStroke,
} from "./types.ts";
import {
    drawDewdropAndRipple,
    drawDrifters,
    drawFireflies,
    drawLadybug,
    drawRewardBloom,
    drawSparrow,
    spawnDrifter,
} from "./visitors.ts";

interface FlyingVisitorSpec {
    px: number;
    py: number;
    scareSpeed: number;
    scareDist: number;
    departVx: number;
    departVy: number;
    departDur: number;
    departFadeDur: number;
    returnEnd: number;
    returnShow: number;
    arcDx: number;
    arcDy: number;
    arcLift: number;
    returnFadeMul: number;
    returnFlapUntil: number;
    trackPerchedPos?: boolean;
    stepDepart: (dAge: number) => void;
    isDepartFlapping: (dAge: number) => boolean;
    draw: (
        x: number,
        y: number,
        alpha: number,
        active: boolean,
        departing: boolean,
    ) => void;
}

function stepFlyingVisitor(
    runtime: BotanicalRuntimeState,
    pointer: BotanicalPointerState,
    pSpeed: number,
    timeSec: number,
    scale: number,
    visFade: number,
    flyDir: number,
    reducedMotion: boolean,
    spec: FlyingVisitorSpec,
): void {
    if (runtime.visitorMode === "perched") {
        if (
            !reducedMotion &&
            pSpeed > spec.scareSpeed &&
            Math.hypot(spec.px - pointer.x, spec.py - pointer.y) <
                spec.scareDist * scale
        ) {
            runtime.visitorMode = "departing";
            runtime.visitorStateStartSec = timeSec;
            runtime.visitorX = spec.px;
            runtime.visitorY = spec.py;
            runtime.visitorVx = spec.departVx * flyDir;
            runtime.visitorVy = spec.departVy;
        } else {
            if (spec.trackPerchedPos) {
                runtime.visitorX = spec.px;
                runtime.visitorY = spec.py;
            }
            spec.draw(spec.px, spec.py, visFade, false, false);
        }
        return;
    }
    if (runtime.visitorMode === "departing") {
        const dAge = timeSec - runtime.visitorStateStartSec;
        if (dAge > spec.departDur) {
            runtime.visitorMode = "returning";
            runtime.visitorStateStartSec = timeSec;
        } else {
            spec.stepDepart(dAge);
            const alpha = clamp(1 - dAge / spec.departFadeDur, 0, 1) * visFade;
            spec.draw(
                runtime.visitorX,
                runtime.visitorY,
                alpha,
                spec.isDepartFlapping(dAge),
                true,
            );
        }
        return;
    }
    const rAge = timeSec - runtime.visitorStateStartSec;
    if (rAge > spec.returnEnd) {
        runtime.visitorMode = "perched";
    } else if (rAge > spec.returnShow) {
        const retP = clamp((rAge - spec.returnShow) / 1.5, 0, 1);
        const ease = easeOutCubic(retP);
        const arcX = spec.px + (1 - ease) * flyDir * spec.arcDx * scale;
        const arcY = spec.py - (1 - ease) * spec.arcDy * scale -
            Math.sin(retP * Math.PI) * spec.arcLift * scale;
        const alpha = clamp(retP * spec.returnFadeMul, 0, 1) * visFade;
        spec.draw(arcX, arcY, alpha, retP < spec.returnFlapUntil, false);
    }
}

export function generateBotanicalScene(
    speciesModule: BotanicalSpeciesModule,
    w: number,
    h: number,
    dateKey: string,
    embedded = false,
    dockInsets?: BotanicalDockInsets,
    options?: GenerateBotanicalSceneOptions,
): BotanicalScene {
    const species = speciesModule.species;
    const isNarrow = !embedded && w < 720;
    const isWide = embedded || w >= 1024;
    const archetype: BotanicalArchetype = !isNarrow && !embedded
        ? resolveBotanicalArchetype(species, dateKey, options?.archetype)
        : 0;
    const targetSide: "left" | "right" =
        !embedded && options?.sceneSide === "left" && w >= 768
            ? "left"
            : "right";
    const rng = mulberry32(
        hashString(`${dateKey}:${species}:v7:a${archetype}`),
    );
    const rand = (lo: number, hi: number) => lo + rng() * (hi - lo);
    const solar = resolveSolarTerm(dateKey);
    const S = isNarrow
        ? clamp(Math.min(w / 500, h / 860), 0.62, 0.82)
        : clamp(Math.min(w / 1440, h / 900), 0.56, 1.18);

    const branches: BranchData[] = [];
    const ornaments: BotanicalOrnament[] = [];
    const rocks: RockStroke[] = [];
    const dockTop = dockInsets?.top ?? 0;
    const dockRight = targetSide === "left"
        ? (dockInsets?.left ?? 0)
        : (dockInsets?.right ?? 0);
    const dockBottom = dockInsets?.bottom ?? 0;
    const topShift = !embedded && !isNarrow ? dockTop * 0.75 : 0;
    const narrowRootY = h - Math.max(92, h * 0.115) - dockBottom;
    const rootX = isNarrow ? w + 10 * S : w + 16 * S - dockRight * 0.4;
    const rootY = isNarrow ? narrowRootY : h + 16 * S - dockBottom * 0.3;

    const genCtx: BotanicalSceneGenContext = {
        w,
        h,
        S,
        isNarrow,
        isWide,
        embedded,
        archetype,
        solar,
        rng,
        rand,
        rootX,
        rootY,
        dockTop,
        dockRight,
        dockBottom,
        topShift,
        narrowRootY,
        branches,
        ornaments,
        rocks,
    };

    if (isWide || isNarrow) {
        const echoScale = isNarrow ? 0.9 : 1;
        const tr0 = isNarrow
            ? { x: w + 8, y: rand(215, 235) * S }
            : { x: w + 10, y: rand(96, 118) * S + topShift };
        const tr3 = isNarrow
            ? { x: w - rand(130, 158) * S, y: tr0.y + rand(72, 92) * S }
            : { x: w - rand(180, 225) * S, y: tr0.y + rand(112, 142) * S };
        const echo = sampleBranch(
            tr0,
            {
                x: tr0.x - (isNarrow ? 50 : 75) * S,
                y: tr0.y + (isNarrow ? 6 : 8) * S,
            },
            {
                x: tr3.x + (isNarrow ? 42 : 65) * S,
                y: tr3.y - (isNarrow ? 30 : 46) * S,
            },
            tr3,
            {
                steps: 26,
                widthStart: (isNarrow ? 1.05 : 1.3) * S,
                widthEnd: 0.42 * S,
                t0: 0.22,
                t1: 0.62,
                flexSpan: 0.95,
                phase: 2.6,
                ghost: true,
                wobble: 0.9 * S * echoScale,
            },
            rng,
        );
        branches.push(echo);
        speciesModule.populateEchoOrnaments(genCtx, echo, echoScale);
    }

    speciesModule.generateMain(genCtx);

    // Dual-envelope workspace clearance around central search bar & inline AI / app plate on wide desktop
    if (!isNarrow && !embedded) {
        applyWorkspaceClearance(branches, w, h, S);
    }

    if (embedded) {
        return {
            species,
            module: speciesModule,
            side: "right",
            archetype,
            branches,
            ornaments,
            rocks,
            scale: S,
            visitorAnchor: null,
            rewardAnchor: null,
        };
    }

    // Post-generation anchors for micro-ecology visitors & reward blooms
    // (sampled after all branch/ornament geometry to preserve deterministic layout).
    const fgBranches = branches.filter((b) => !b.ghost);
    const canopyBounds = createBounds();
    for (const b of fgBranches) {
        for (const pt of b.points) expandBounds(canopyBounds, pt.x, pt.y);
    }
    const hasCanopy = Number.isFinite(canopyBounds.minX);
    const canopyW = hasCanopy
        ? Math.max(80 * S, canopyBounds.maxX - canopyBounds.minX)
        : 260 * S;
    const canopyH = hasCanopy
        ? Math.max(80 * S, canopyBounds.maxY - canopyBounds.minY)
        : 260 * S;
    const fireflies: FireflySeed[] = hasCanopy
        ? [
            {
                x: clamp(
                    canopyBounds.minX + canopyW * 0.34,
                    48 * S,
                    w - 48 * S,
                ),
                y: clamp(
                    canopyBounds.minY + canopyH * 0.36,
                    48 * S,
                    h - 48 * S,
                ),
                phase: rand(0, 6.28),
                speed: 0.42,
            },
            {
                x: clamp(
                    canopyBounds.minX + canopyW * 0.66,
                    48 * S,
                    w - 48 * S,
                ),
                y: clamp(
                    canopyBounds.minY + canopyH * 0.62,
                    48 * S,
                    h - 48 * S,
                ),
                phase: rand(0, 6.28),
                speed: 0.33,
            },
        ]
        : [
            {
                x: w - (isNarrow ? 105 : 220) * S,
                y: h - (isNarrow ? 150 : 280) * S,
                phase: rand(0, 6.28),
                speed: 0.42,
            },
            {
                x: w - (isNarrow ? 175 : 350) * S,
                y: h - (isNarrow ? 210 : 390) * S,
                phase: rand(0, 6.28),
                speed: 0.33,
            },
        ];

    const { visitorAnchor, rewardAnchor } = speciesModule.buildAnchors(
        genCtx,
        fgBranches,
        fireflies,
    );

    const fgSpeckBranches = branches.filter((b) =>
        !b.ghost && (species !== "fern" || b.points.length >= 40)
    );
    const dewOrnIndex = visitorAnchor?.kind === "dew-or-firefly" &&
            visitorAnchor.ornament
        ? ornaments.indexOf(visitorAnchor.ornament)
        : -1;

    const accBounds = createBounds();
    for (const b of branches) {
        if (b.ghost) continue;
        for (const pt of b.points) expandBounds(accBounds, pt.x, pt.y);
    }
    for (const r of rocks) {
        for (const pt of r.points) expandBounds(accBounds, pt.x, pt.y);
    }
    for (const ff of fireflies) expandBounds(accBounds, ff.x, ff.y);
    const pad = 48 * S;
    const bounds: BotanicalSceneBounds | undefined =
        Number.isFinite(accBounds.minX)
            ? {
                minX: accBounds.minX - pad,
                minY: accBounds.minY - pad,
                maxX: accBounds.maxX + pad,
                maxY: accBounds.maxY + pad,
            }
            : undefined;

    const builtScene: BotanicalScene = {
        species,
        module: speciesModule,
        side: "right",
        archetype,
        branches,
        ornaments,
        rocks,
        scale: S,
        visitorAnchor,
        rewardAnchor,
        bounds,
        fgSpeckBranches,
        dewOrnIndex,
    };
    if (targetSide === "left") {
        mirrorSceneGeometryToLeft(builtScene, w);
    }
    return builtScene;
}

export function renderBotanicalFrame(params: BotanicalRenderParams): number {
    const {
        ctx,
        scene,
        width,
        height,
        timeSec,
        dt,
        rawProgress,
        reducedMotion,
        windCalm,
        searchFocused,
        embedded,
        palette,
        pointer: rawPointer,
        drifters,
        frameSeq,
        runtime,
        sceneSide = "right",
        cache,
        dpr = 1,
    } = params;
    let nextDriftSpawn = params.lastDriftSpawn;

    const legacyMirrorLeft = !embedded && sceneSide === "left" &&
        width >= 768 && scene.side !== "left";
    const pointer: BotanicalPointerState = legacyMirrorLeft
        ? {
            ...rawPointer,
            x: rawPointer.x > -1000 ? width - rawPointer.x : rawPointer.x,
            vx: -rawPointer.vx,
        }
        : rawPointer;

    if (runtime && !reducedMotion && !embedded) {
        runtime.fireflySimSec += dt;
    }
    const breezeImpulse = runtime
        ? stepBotanicalWindSpring(runtime, dt, reducedMotion)
        : 0;

    if (runtime && !reducedMotion && !embedded && rawProgress >= 1) {
        if (runtime.nextGustSec < -100) {
            runtime.nextGustSec = timeSec + 4.5;
        } else if (timeSec >= runtime.nextGustSec) {
            triggerBotanicalGust(runtime, timeSec);
        }
    }

    const gustEnv = evalGustEnvelope(runtime, timeSec, windCalm, reducedMotion);
    const windEnergy = clamp(gustEnv + Math.abs(breezeImpulse) * 0.85, 0, 1.2);
    const activeCache = cache && !embedded ? cache : undefined;
    const effectiveAtmosphereSide = legacyMirrorLeft ? "right" : sceneSide;
    if (activeCache) {
        syncBotanicalCache(
            activeCache,
            scene,
            palette,
            width,
            height,
            dpr,
            effectiveAtmosphereSide,
        );
    }

    ctx.clearRect(0, 0, width, height);
    if (legacyMirrorLeft) {
        ctx.save();
        ctx.translate(width, 0);
        ctx.scale(-1, 1);
    }

    if (
        !activeCache ||
        !drawCachedAtmosphere(
            activeCache,
            ctx,
            width,
            height,
            scene.scale,
            palette,
            rawProgress,
            embedded,
            effectiveAtmosphereSide,
        )
    ) {
        drawAtmosphericStage(
            ctx,
            width,
            height,
            scene.scale,
            palette,
            rawProgress,
            embedded,
            effectiveAtmosphereSide,
        );
    }

    const evalBranch = (b: BranchData) =>
        computeBranchWorldPoints(
            b,
            timeSec,
            reducedMotion,
            windCalm,
            scene.scale,
            frameSeq,
            breezeImpulse,
            runtime,
        );

    const drawBranchesWhere = (pred: (b: BranchData) => boolean) => {
        for (const b of scene.branches) {
            if (!pred(b)) continue;
            drawTaperedBranch(
                ctx,
                b,
                scene.species,
                rawProgress,
                timeSec,
                reducedMotion,
                windCalm,
                scene.scale,
                frameSeq,
                palette,
                breezeImpulse,
                runtime,
            );
        }
    };

    // Precompute pointer twig-bend physics on foreground branches
    const pSpeed = embedded ? 0 : Math.hypot(pointer.vx, pointer.vy);
    if (!reducedMotion && !embedded) {
        const pushRadius = 110 * scene.scale;
        for (const b of scene.branches) {
            if (b.ghost || b.points.length < 4) continue;
            let vel = b.tipVel ?? 0;
            let push = b.tipPush ?? 0;
            if (pSpeed > 18) {
                const probePt =
                    b.points[Math.floor((b.points.length - 1) * 0.72)];
                const dist = Math.hypot(
                    probePt.x - pointer.x,
                    probePt.y - pointer.y,
                );
                if (dist < pushRadius) {
                    const influence = (1 - dist / pushRadius) *
                        clamp(pointer.vx * 0.0005, -0.22, 0.22);
                    vel = clamp(vel + influence * 6.0 * dt, -2.5, 2.5);
                }
            }
            if (Math.abs(push) > 1e-4 || Math.abs(vel) > 1e-4) {
                const accel = -18.0 * push - 4.2 * vel;
                vel += accel * dt;
                push = clamp(push + vel * dt, -0.45, 0.45);
                if (Math.abs(push) < 0.0012 && Math.abs(vel) < 0.0012) {
                    push = 0;
                    vel = 0;
                }
            }
            b.tipPush = push;
            b.tipVel = vel;
        }
    } else {
        for (const b of scene.branches) {
            b.tipPush = 0;
            b.tipVel = 0;
        }
    }

    // Precompute ornament world transforms & interactive physics once per frame
    interface ActiveOrnItem {
        o: BotanicalOrnament;
        wx: number;
        wy: number;
        angle: number;
        op: number;
    }
    const activeOrns: ActiveOrnItem[] = [];
    let dewMatchedItem: ActiveOrnItem | null = null;
    const dewOrnIdx = scene.dewOrnIndex ?? -1;

    for (let oi = 0; oi < scene.ornaments.length; oi++) {
        const o = scene.ornaments[oi];
        const op = clamp((rawProgress - o.t0) / (o.t1 - o.t0), 0, 1);
        if (op <= 0.005) continue;

        const wp = evalBranch(o.branch)[o.idx];

        if (!reducedMotion && !o.ghost && !embedded) {
            if (pSpeed > 18) {
                const dist = Math.hypot(wp.x - pointer.x, wp.y - pointer.y);
                if (dist < 88) {
                    const influence = (1 - dist / 88) *
                        clamp(pointer.vx * 0.00055, -0.22, 0.22);
                    o.vel += influence * 14 * dt;
                    if (
                        rawProgress >= 1 &&
                        pSpeed > 260 &&
                        drifters.length < 3 &&
                        timeSec - pointer.lastRustleSpawn > 2.8
                    ) {
                        spawnDrifter(
                            scene,
                            drifters,
                            timeSec,
                            windCalm,
                            frameSeq,
                            o,
                        );
                        pointer.lastRustleSpawn = timeSec;
                    }
                }
            }
            o.vel += -o.push * 22 * dt;
            o.vel *= Math.pow(0.08, dt);
            o.push = clamp(o.push + o.vel * dt * 12, -0.32, 0.32);
            if (Math.abs(o.push) < 0.001 && Math.abs(o.vel) < 0.001) {
                o.push = 0;
                o.vel = 0;
            }
        } else {
            o.push = 0;
            o.vel = 0;
        }

        const sway = reducedMotion
            ? 0
            : (windEnergy > 0.002
                ? Math.sin(timeSec * 1.85 + o.phase) * 0.044 * windEnergy
                : 0) + o.push;
        const item: ActiveOrnItem = {
            o,
            wx: wp.x,
            wy: wp.y,
            angle: wp.angle + o.angleOffset + sway,
            op,
        };
        activeOrns.push(item);
        if (oi === dewOrnIdx) dewMatchedItem = item;
    }

    const drawOrnamentFast = (item: ActiveOrnItem, layerA: number) => {
        if (
            activeCache &&
            drawCachedOrnament(
                activeCache,
                ctx,
                scene,
                item.o,
                item.wx,
                item.wy,
                item.angle,
                item.op,
                palette,
                layerA,
            )
        ) {
            return;
        }
        scene.module.drawOrnament(
            ctx,
            item.o,
            item.wx,
            item.wy,
            item.angle,
            item.op,
            palette,
            layerA,
        );
    };

    // Layer 1: Distant ghost & midground echo branches & ornaments
    drawBranchesWhere((b) => b.ghost);
    for (const item of activeOrns) {
        if (item.o.ghost) drawOrnamentFast(item, 0.15);
    }
    drawBranchesWhere((b) => Boolean(b.midground) && !b.ghost);
    for (const item of activeOrns) {
        if (item.o.midground && !item.o.ghost) drawOrnamentFast(item, 0.45);
    }

    // Slope rocks & moss base (for fern)
    if (
        scene.rocks.length > 0 &&
        (!activeCache ||
            !drawCachedRocks(activeCache, ctx, scene, rawProgress, palette))
    ) {
        for (const rock of scene.rocks) {
            drawRockBase(ctx, rock, rawProgress, scene.scale, palette);
        }
    }

    // Layer 2: Foreground calligraphic branches
    drawBranchesWhere((b) => !b.ghost && !b.midground);

    // Layer 3: Foreground botanical ornaments
    for (const item of activeOrns) {
        if (!item.o.ghost && !item.o.midground) {
            if (
                palette.isDark &&
                !embedded &&
                !palette.overPhoto &&
                !palette.solidSurface &&
                item.o.tint === "accent"
            ) {
                const orn = item.o;
                const skipHalo = orn.kind === "fernPinna" ||
                    orn.kind === "fernCrozier";
                if (!skipHalo) {
                    const haloRadius = orn.kind === "eucalyptus"
                        ? orn.rx * 1.3
                        : ("size" in orn ? orn.size : 24) * 1.65;
                    const haloX = orn.kind === "eucalyptus"
                        ? item.wx +
                            Math.cos(item.angle) * (orn.stemLen + orn.rx * 0.8)
                        : item.wx;
                    const haloY = orn.kind === "eucalyptus"
                        ? item.wy +
                            Math.sin(item.angle) * (orn.stemLen + orn.rx * 0.8)
                        : item.wy;
                    const peakAlpha = orn.kind === "eucalyptus"
                        ? 0.08
                        : orn.kind === "mapleLeaf"
                        ? 0.18
                        : 0.24;
                    ctx.save();
                    ctx.globalCompositeOperation = "screen";
                    ctx.beginPath();
                    ctx.arc(haloX, haloY, haloRadius, 0, Math.PI * 2);
                    fillRadialWash(
                        ctx,
                        haloX,
                        haloY,
                        0,
                        haloX,
                        haloY,
                        haloRadius,
                        [
                            [0, palette.wash("accent", peakAlpha * item.op)],
                            [
                                0.34,
                                palette.wash(
                                    "accent",
                                    peakAlpha * 0.42 * item.op,
                                ),
                            ],
                            [
                                0.68,
                                palette.wash(
                                    "accent",
                                    peakAlpha * 0.10 * item.op,
                                ),
                            ],
                            [1, palette.wash("accent", 0)],
                        ],
                    );
                    ctx.restore();
                }
            }
            drawOrnamentFast(item, 1.0);
        }
    }

    // Layer 4: 泥金砂子与飞墨微尘（点亮主景花簇周边空间；繁底双勾模式收敛防脏）
    if (rawProgress > 0.72 && palette.photoStyle !== "gongbi-line") {
        const speckFade = easeOutCubic(
            clamp((rawProgress - 0.72) / 0.28, 0, 1),
        );
        const fgBranches = scene.fgSpeckBranches ??
            scene.branches.filter((b) =>
                !b.ghost && (scene.species !== "fern" || b.points.length >= 40)
            );
        for (let bi = 0; bi < Math.min(2, fgBranches.length); bi++) {
            const b = fgBranches[bi];
            const pts = evalBranch(b);
            if (pts.length < 3) continue;
            const anchor =
                pts[Math.floor(pts.length * (bi === 0 ? 0.84 : 0.68))];
            const speckCount = bi === 0 ? 3 : 2;
            for (let k = 0; k < speckCount; k++) {
                const seedAngle = b.phase * 3.1 + k * 1.38 + bi * 1.4;
                const dist = (12 + k * 15) * scene.scale;
                const sx = anchor.x + Math.cos(seedAngle) * dist;
                const sy = anchor.y + Math.sin(seedAngle) * dist * 0.78;
                const sr = (scene.species === "fern"
                    ? (0.65 + ((k + bi) % 3) * 0.35)
                    : (0.60 + ((k + bi) % 4) * 0.28)) * scene.scale;
                ctx.beginPath();
                ctx.arc(sx, sy, sr, 0, Math.PI * 2);
                ctx.fillStyle = palette.isDark
                    ? (k % 3 === 1
                        ? palette.waterline("accent", 0.38 * speckFade)
                        : palette.goldDust(
                            (0.36 + (k % 3) * 0.16) * speckFade,
                        ))
                    : (k % 3 === 0
                        ? palette.goldDust(0.38 * speckFade)
                        : k % 3 === 1
                        ? palette.waterline("accent", 0.36 * speckFade)
                        : palette.inkGrade("nong", 0.28 * speckFade));
                ctx.fill();
            }
        }
    }

    if (!embedded) {
        const pDecay = Math.exp(-12 * dt);
        pointer.vx *= pDecay;
        pointer.vy *= pDecay;
    }

    // Layer 5: 3D-tumbling drifters
    if (!reducedMotion && !embedded && rawProgress >= 1) {
        if (
            !searchFocused &&
            timeSec - nextDriftSpawn > 7.5 &&
            drifters.length < 2
        ) {
            spawnDrifter(scene, drifters, timeSec, windCalm, frameSeq);
            nextDriftSpawn = timeSec;
        }
        drawDrifters(
            ctx,
            scene,
            drifters,
            height,
            timeSec,
            dt,
            palette,
            gustEnv + breezeImpulse,
        );
    }

    // Layer 6: Micro-ecology visitors & tasks-cleared reward blooms
    if (!embedded && runtime) {
        if (
            (!scene.visitorAnchor ||
                scene.visitorAnchor.kind === "dew-or-firefly") &&
            runtime.visitorMode !== "perched"
        ) {
            runtime.visitorMode = "perched";
        }
        if (
            (!scene.visitorAnchor ||
                scene.visitorAnchor.kind !== "dew-or-firefly" ||
                palette.isDark) &&
            runtime.dewState !== "hanging"
        ) {
            runtime.dewState = "hanging";
        }
    }
    if (!embedded && runtime && rawProgress > 0.78) {
        const visFade = easeOutCubic(clamp((rawProgress - 0.78) / 0.22, 0, 1));
        const facingRight = scene.side === "left" && !legacyMirrorLeft;
        const flyDir = facingRight ? 1 : -1;
        if (scene.visitorAnchor) {
            const va = scene.visitorAnchor;
            const anchorPt = evalBranch(va.branch)[va.idx];

            if (va.kind === "sparrow") {
                stepFlyingVisitor(
                    runtime,
                    pointer,
                    pSpeed,
                    timeSec,
                    scene.scale,
                    visFade,
                    flyDir,
                    reducedMotion,
                    {
                        px: anchorPt.x,
                        py: anchorPt.y,
                        scareSpeed: 30,
                        scareDist: 96,
                        departVx: 74,
                        departVy: -62,
                        departDur: 2.4,
                        departFadeDur: 2.2,
                        returnEnd: 18,
                        returnShow: 16.5,
                        arcDx: 52,
                        arcDy: 34,
                        arcLift: 10,
                        returnFadeMul: 1.6,
                        returnFlapUntil: 0.62,
                        trackPerchedPos: true,
                        stepDepart: (dAge) => {
                            const lift = dAge < 0.45 ? -48 * dt : -14 * dt;
                            runtime.visitorVx += 18 * flyDir * dt;
                            runtime.visitorVy += lift;
                            runtime.visitorX += runtime.visitorVx *
                                scene.scale * dt;
                            runtime.visitorY += runtime.visitorVy *
                                scene.scale * dt;
                        },
                        isDepartFlapping: (dAge) =>
                            dAge < 0.55 || Math.floor(dAge * 5) % 2 === 0,
                        draw: (x, y, alpha, flapping) =>
                            drawSparrow(
                                ctx,
                                x,
                                y,
                                scene.scale,
                                alpha,
                                palette,
                                flapping,
                                timeSec,
                                reducedMotion,
                                facingRight,
                            ),
                    },
                );
            } else if (va.kind === "ladybug") {
                const leafAng = anchorPt.angle + va.angleOffset;
                stepFlyingVisitor(
                    runtime,
                    pointer,
                    pSpeed,
                    timeSec,
                    scene.scale,
                    visFade,
                    flyDir,
                    reducedMotion,
                    {
                        px: anchorPt.x + Math.cos(leafAng) * va.leafSize * 0.72,
                        py: anchorPt.y + Math.sin(leafAng) * va.leafSize * 0.72,
                        scareSpeed: 25,
                        scareDist: 88,
                        departVx: 52,
                        departVy: -46,
                        departDur: 2.2,
                        departFadeDur: 2.0,
                        returnEnd: 16,
                        returnShow: 14.5,
                        arcDx: 28,
                        arcDy: 22,
                        arcLift: 6,
                        returnFadeMul: 1.5,
                        returnFlapUntil: 0.7,
                        stepDepart: (dAge) => {
                            runtime.visitorVy -= 14 * dt;
                            runtime.visitorX += (runtime.visitorVx +
                                Math.sin(dAge * 5) * 28) * scene.scale * dt;
                            runtime.visitorY += runtime.visitorVy *
                                scene.scale * dt;
                        },
                        isDepartFlapping: () => true,
                        draw: (x, y, alpha, flying, departing) =>
                            drawLadybug(
                                ctx,
                                x,
                                y,
                                departing ? -0.6 : leafAng,
                                scene.scale,
                                alpha,
                                palette,
                                flying,
                                timeSec,
                                reducedMotion,
                            ),
                    },
                );
            } else if (va.kind === "dew-or-firefly") {
                let tipX = anchorPt.x + va.tipOffsetX;
                let tipY = anchorPt.y + va.tipOffsetY;
                if (va.ornament) {
                    const matched = dewMatchedItem ??
                        activeOrns.find((item) => item.o === va.ornament);
                    if (matched) {
                        const local = evalDewOrnamentTipLocal(va.ornament);
                        const cosA = Math.cos(matched.angle);
                        const sinA = Math.sin(matched.angle);
                        tipX = matched.wx + local.x * cosA - local.y * sinA;
                        tipY = matched.wy + local.x * sinA + local.y * cosA;
                    }
                }
                if (!palette.isDark) {
                    if (
                        !reducedMotion &&
                        runtime.dewState === "hanging" &&
                        pSpeed > 25 &&
                        Math.hypot(tipX - pointer.x, tipY - pointer.y) <
                            84 * scene.scale
                    ) {
                        runtime.dewState = "falling";
                        runtime.dewStateStartSec = timeSec;
                        runtime.dewFallDist = 0;
                    }
                    drawDewdropAndRipple(
                        ctx,
                        tipX,
                        tipY,
                        runtime,
                        timeSec,
                        dt,
                        scene.scale,
                        palette,
                        reducedMotion,
                    );
                }
            }

            if (palette.isDark) {
                drawFireflies(
                    ctx,
                    va.fireflies,
                    runtime,
                    timeSec,
                    scene.scale,
                    palette,
                    pointer,
                    reducedMotion,
                );
            }
        }

        if (runtime.awakened && scene.rewardAnchor) {
            drawRewardBloom(
                ctx,
                scene,
                scene.rewardAnchor,
                runtime,
                timeSec,
                reducedMotion,
                windCalm,
                frameSeq,
                breezeImpulse,
                palette,
            );
        }
    }

    if (legacyMirrorLeft) {
        ctx.restore();
    }

    return nextDriftSpawn;
}
