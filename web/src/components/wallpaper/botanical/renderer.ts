import { resolveSolarTerm } from "../solar-terms.ts";
import { drawAtmosphericStage } from "./atmosphere.ts";
import {
    acquireBranchScratch,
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
    evalBranchBendBasis,
    evalDewOrnamentTipLocal,
    evalGustEnvelope,
    evalVisitorRoamProgress,
    expandBounds,
    type FlyingVisitorKind,
    hashString,
    inTimeWindow,
    isCompactBotanicalViewport,
    mirrorSceneGeometryToLeft,
    mulberry32,
    resolveBotanicalArchetype,
    resolveBranchSpringParams,
    resolveVisitorRoamDuration,
    sampleBranch,
    stepBotanicalWindSpring,
    triggerBotanicalGust,
} from "./physics.ts";
import {
    applyBranchDryBrushStrokes,
    drawRockBase,
    drawTaperedBranch,
    fillRadialWash,
} from "./strokes.ts";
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
    BotanicalSoftClearRect,
    BotanicalSpeciesModule,
    BranchData,
    FireflySeed,
    GenerateBotanicalSceneOptions,
    RockStroke,
} from "./types.ts";
import {
    drawLightMotes,
    drawLightShaftVeil,
    stepLightMotes,
} from "./light-motes.ts";
import {
    drawButterfly,
    drawDamselfly,
    drawDewdropAndRipple,
    drawDragonfly,
    drawDrifters,
    drawMorningSilkThread,
    drawPlumCompanion,
    drawRewardBloom,
    drawSparrow,
    spawnDrifter,
} from "./visitors.ts";

interface FlyingVisitorSpec {
    kind: FlyingVisitorKind;
    px: number;
    py: number;
    roamTargetX?: number;
    roamTargetY?: number;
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
    onRoamMid?: () => void;
    onRoamLand?: () => void;
    onReturnLand?: () => void;
    stepDepart: (dAge: number) => void;
    isDepartFlapping: (dAge: number) => boolean;
    draw: (
        x: number,
        y: number,
        alpha: number,
        active: boolean,
        departing: boolean,
        flightFacingRight?: boolean,
        pitch?: number,
    ) => void;
}

function scheduleNextRoam(
    runtime: BotanicalRuntimeState,
    timeSec: number,
    frameSeq: number,
    minGap = 20,
    span = 8,
): void {
    const jitter = (((Math.floor(timeSec * 5) + frameSeq) * 0.6180339) % 1 +
        1) % 1;
    runtime.nextRoamSec = timeSec + minGap + jitter * span;
}

function applyLandingImpulse(
    branch: BranchData,
    strength: number,
    ornament?: BotanicalOrnament,
): void {
    if (branch.ghost || branch.points.length < 4) return;
    const midIdx = Math.round((branch.points.length - 1) * 0.65);
    const sample = branch.worldCache?.[midIdx] ?? branch.points[midIdx];
    const { by } = evalBranchBendBasis(sample.angle);
    const dir = Math.abs(by) > 0.15 ? Math.sign(by) : 1;
    branch.tipVel = clamp((branch.tipVel ?? 0) + strength * dir, -4.5, 4.5);
    if (ornament) {
        ornament.vel = clamp(ornament.vel + 0.36, -1.8, 1.8);
    }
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
    if (runtime.visitorMode === "roaming") {
        const dur = Math.max(0.25, runtime.roamDurSec);
        const rawP = clamp(
            (timeSec - runtime.visitorStateStartSec) / dur,
            0,
            1,
        );
        const p = evalVisitorRoamProgress(spec.kind, rawP);
        const tx = spec.roamTargetX ?? spec.px;
        const ty = spec.roamTargetY ?? spec.py;
        const evalArc = (t: number, rawT: number) => {
            const u = 1 - t;
            const x = u * u * runtime.roamFromX +
                2 * u * t * runtime.roamWaypointX +
                t * t * tx;
            const lift = spec.kind === "sparrow" ? 14 : 6;
            const flutter = spec.kind === "butterfly"
                ? Math.sin(rawT * Math.PI * 3) * 4.5 * scale
                : 0;
            const y = u * u * runtime.roamFromY +
                2 * u * t * runtime.roamWaypointY +
                t * t * ty -
                Math.sin(t * Math.PI) * lift * scale - flutter;
            return { x, y };
        };
        const cur = evalArc(p, rawP);
        const nextRaw = Math.min(1, rawP + 0.03);
        const next = evalArc(evalVisitorRoamProgress(spec.kind, nextRaw), nextRaw);
        const tangentDx = next.x - cur.x;
        const tangentDy = next.y - cur.y;
        const flightFacing = tangentDx > 0.15
            ? true
            : tangentDx < -0.15
            ? false
            : undefined;
        const flightPitch = Math.hypot(tangentDx, tangentDy) > 0.2
            ? clamp(
                Math.atan2(tangentDy, Math.max(1, Math.abs(tangentDx))) * 0.32,
                -0.28,
                0.28,
            )
            : 0;
        const arcX = cur.x;
        const arcY = cur.y;
        runtime.visitorX = arcX;
        runtime.visitorY = arcY;

        if (
            !reducedMotion &&
            pSpeed > spec.scareSpeed * 1.4 &&
            Math.hypot(arcX - pointer.x, arcY - pointer.y) <
                spec.scareDist * 0.85 * scale
        ) {
            runtime.visitorMode = "departing";
            runtime.visitorStateStartSec = timeSec;
            runtime.visitorVx = spec.departVx * flyDir;
            runtime.visitorVy = spec.departVy;
            spec.draw(arcX, arcY, visFade, true, true, runtime.visitorVx > 0, -0.18);
            return;
        }

        if (rawP >= 0.46 && !runtime.roamDidMidAction) {
            runtime.roamDidMidAction = true;
            spec.onRoamMid?.();
        }
        if (rawP >= 1) {
            runtime.visitorPerchIdx = runtime.roamTargetPerchIdx;
            runtime.visitorMode = "perched";
            runtime.visitorX = tx;
            runtime.visitorY = ty;
            spec.onRoamLand?.();
            spec.draw(tx, ty, visFade, false, false);
            return;
        }
        const activeFlap = spec.kind === "sparrow" ? rawP < 0.68 : true;
        spec.draw(arcX, arcY, visFade, activeFlap, false, flightFacing, flightPitch);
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
            const departFacing = runtime.visitorVx > 0;
            const departPitch = clamp(
                Math.atan2(
                    runtime.visitorVy,
                    Math.max(1, Math.abs(runtime.visitorVx)),
                ) * 0.28,
                -0.30,
                0.25,
            );
            spec.draw(
                runtime.visitorX,
                runtime.visitorY,
                alpha,
                spec.isDepartFlapping(dAge),
                true,
                departFacing,
                departPitch,
            );
        }
        return;
    }
    const rAge = timeSec - runtime.visitorStateStartSec;
    if (rAge > spec.returnEnd) {
        runtime.visitorMode = "perched";
        spec.onReturnLand?.();
    } else if (rAge > spec.returnShow) {
        const retP = clamp((rAge - spec.returnShow) / 1.5, 0, 1);
        const ease = easeOutCubic(retP);
        const arcX = spec.px + (1 - ease) * flyDir * spec.arcDx * scale;
        const arcY = spec.py - (1 - ease) * spec.arcDy * scale -
            Math.sin(retP * Math.PI) * spec.arcLift * scale;
        const alpha = clamp(retP * spec.returnFadeMul, 0, 1) * visFade;
        spec.draw(
            arcX,
            arcY,
            alpha,
            retP < spec.returnFlapUntil,
            false,
            flyDir < 0,
            0.12 * (1 - ease),
        );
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
    const isNarrow = isCompactBotanicalViewport(w, h, embedded);
    const isLandscapeCompact = !embedded && w >= 768 && h < 540;
    const isPortraitNarrow = isNarrow && !isLandscapeCompact;
    const isWide = (embedded && !isNarrow) || (w >= 1024 && h >= 540);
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
    const desktopS = Math.min(w / 1440, h / 900);
    const tabletBlend = embedded
        ? 0
        : clamp((1360 - w) / (1360 - 768), 0, 1);
    const tabletS = Math.min(w / 980, h / 880);
    const resolvedDesktopS = tabletBlend > 0
        ? Math.max(
            desktopS,
            desktopS + (tabletS - desktopS) * Math.pow(tabletBlend, 0.72),
        )
        : desktopS;
    const S = isLandscapeCompact
        ? clamp(Math.min(w / 960, h / 540), 0.44, 0.58)
        : isPortraitNarrow
        ? clamp(Math.min(w / 420, h / 820), 0.72, 0.96)
        : clamp(resolvedDesktopS, 0.68, 1.18);

    const branches: BranchData[] = [];
    const ornaments: BotanicalOrnament[] = [];
    const rocks: RockStroke[] = [];
    const dockTop = dockInsets?.top ?? 0;
    const dockRight = targetSide === "left"
        ? (dockInsets?.left ?? 0)
        : (dockInsets?.right ?? 0);
    const dockBottom = dockInsets?.bottom ?? 0;
    const topShift = !embedded && !isNarrow ? dockTop * 0.75 : 0;
    const narrowRootY = isLandscapeCompact
        ? h - Math.max(32, h * 0.08) - dockBottom
        : h - Math.max(88, h * 0.108) - dockBottom;
    const dockSideInsetFactor = !embedded && w < 1280 ? 0.62 : 0.4;
    const rootX = isNarrow
        ? w + 10 * S
        : w + 16 * S - dockRight * dockSideInsetFactor;
    const rootY = isNarrow ? narrowRootY : h + 16 * S - dockBottom * 0.3;

    const genCtx: BotanicalSceneGenContext = {
        w,
        h,
        S,
        isNarrow,
        isPortraitNarrow,
        isLandscapeCompact,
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

    if (isWide) {
        const echoScale = 1;
        const tr0 = { x: w + 10, y: rand(96, 118) * S + topShift };
        const tr3 = {
            x: w - rand(180, 225) * S,
            y: tr0.y + rand(112, 142) * S,
        };
        const echo = sampleBranch(
            tr0,
            { x: tr0.x - 75 * S, y: tr0.y + 8 * S },
            { x: tr3.x + 65 * S, y: tr3.y - 46 * S },
            tr3,
            {
                steps: 26,
                widthStart: 1.3 * S,
                widthEnd: 0.42 * S,
                t0: 0.22,
                t1: 0.62,
                flexSpan: 0.95,
                phase: 2.6,
                ghost: true,
                wobble: 0.9 * S,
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
    const fgBranches = branches.filter((b) => !b.ghost && !b.midground);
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

    const dewOrnament = visitorAnchor?.kind === "dew-or-firefly"
        ? visitorAnchor.ornament
        : visitorAnchor?.kind === "damselfly"
        ? visitorAnchor.dew?.ornament
        : undefined;
    const dewOrnIndex = dewOrnament ? ornaments.indexOf(dewOrnament) : -1;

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
        dewOrnIndex,
        isSnowSeason: solar.isSnowSeason,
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
        textures = null,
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
        runtime.ambientSimSec += dt;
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
            textures,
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

    // Precompute coupled 2D pointer branch & leaf physics (zero-alloc fast path when idle)
    const pSpeed = embedded ? 0 : Math.hypot(pointer.vx, pointer.vy);
    let leafImpulses: Map<BotanicalOrnament, number> | null = null;
    if (!reducedMotion && !embedded) {
        const hasBranchEnergy = scene.branches.some((b) =>
            !b.ghost &&
            (Math.abs(b.tipPush ?? 0) > 1e-4 || Math.abs(b.tipVel ?? 0) > 1e-4)
        );
        if (pSpeed > 18 || hasBranchEnergy) {
            const VEL_CLAMP = 7.5;
            const readBranchSample = (b: BranchData, idx: number) =>
                b.worldCache && b.worldCache.length === b.points.length
                    ? b.worldCache[idx]
                    : b.points[idx];
            const branchRepBasis = (b: BranchData, idx: number) =>
                evalBranchBendBasis(readBranchSample(b, idx).angle);

            let baseImpulses: Map<BranchData, number> | null = null;
            let propagatedRaw: Map<BranchData, number> | null = null;

            if (pSpeed > 18) {
                const pushRadius = 115 * scene.scale;
                const leafRadius = 88 * scene.scale;
                const probeUs = [0.25, 0.5, 0.72, 0.92] as const;
                leafImpulses = new Map();
                baseImpulses = new Map();
                const leafBranchRaw = new Map<BranchData, number>();

                // 1. Multi-point world-space branch probing with 2D bend-basis projection
                for (const b of scene.branches) {
                    if (b.ghost || b.points.length < 4) continue;
                    let bestDist = Infinity;
                    let bestU = 0.72;
                    let bestAngle = 0;
                    const lastIdx = b.points.length - 1;
                    for (const u of probeUs) {
                        const idx = Math.round(lastIdx * u);
                        const sample = readBranchSample(b, idx);
                        const dist = Math.hypot(
                            sample.x - pointer.x,
                            sample.y - pointer.y,
                        );
                        if (dist < bestDist) {
                            bestDist = dist;
                            bestU = u;
                            bestAngle = sample.angle;
                        }
                    }
                    if (bestDist < pushRadius) {
                        const { bx, by } = evalBranchBendBasis(bestAngle);
                        const projSpeed = pointer.vx * bx + pointer.vy * by;
                        const influence = (1 - bestDist / pushRadius) *
                            Math.pow(bestU, 0.75) *
                            clamp(projSpeed * 0.0018, -1.0, 1.0);
                        baseImpulses.set(b, influence * 95 * dt);
                    }
                }

                // 2. Leaf hit + host-branch bend-basis-aligned leaf-to-branch reaction
                for (const o of scene.ornaments) {
                    if (o.ghost) continue;
                    const op = clamp((rawProgress - o.t0) / (o.t1 - o.t0), 0, 1);
                    if (op <= 0.005) continue;
                    const sample = readBranchSample(o.branch, o.idx);
                    const dist = Math.hypot(
                        sample.x - pointer.x,
                        sample.y - pointer.y,
                    );
                    if (dist < leafRadius) {
                        const leafAng = sample.angle + o.angleOffset;
                        const lnx = -Math.sin(leafAng);
                        const lny = Math.cos(leafAng);
                        const projLeaf = pointer.vx * lnx + pointer.vy * lny;
                        const leafInfluence = (1 - dist / leafRadius) *
                            clamp(projLeaf * 0.0006, -0.26, 0.26);
                        leafImpulses.set(o, leafInfluence * 13 * dt);

                        const { bx, by } = evalBranchBendBasis(sample.angle);
                        const projBranch = pointer.vx * bx + pointer.vy * by;
                        const u = o.idx /
                            Math.max(1, o.branch.points.length - 1);
                        const reaction = (1 - dist / leafRadius) *
                            clamp(projBranch * 0.0018, -1.0, 1.0) *
                            38 * dt * Math.pow(u, 0.65);
                        leafBranchRaw.set(
                            o.branch,
                            (leafBranchRaw.get(o.branch) ?? 0) + reaction,
                        );
                    }
                }

                const leafCap = Math.max(0.05, 16 * dt);
                for (const [b, raw] of leafBranchRaw) {
                    const capped = Math.tanh(raw / leafCap) * leafCap;
                    baseImpulses.set(b, (baseImpulses.get(b) ?? 0) + capped);
                }

                // 3. Bottom-up 2D basis-aligned torque propagation along parentRef chain
                if (baseImpulses.size > 0) {
                    propagatedRaw = new Map();
                    for (const [b, imp] of baseImpulses) {
                        let cur = b;
                        let curImp = imp;
                        let depth = 0;
                        while (
                            cur.parentRef && depth < 6 &&
                            Math.abs(curImp) > 1e-6
                        ) {
                            const parent = cur.parentRef.branch;
                            const curBasis = branchRepBasis(
                                cur,
                                Math.round((cur.points.length - 1) * 0.65),
                            );
                            const parentBasis = branchRepBasis(
                                parent,
                                cur.parentRef.idx,
                            );
                            const align = clamp(
                                curBasis.bx * parentBasis.bx +
                                    curBasis.by * parentBasis.by,
                                -1,
                                1,
                            );
                            const parentU = cur.parentRef.idx /
                                Math.max(1, parent.points.length - 1);
                            const widthRatio = clamp(
                                cur.widthStart / Math.max(0.5, parent.widthStart),
                                0.15,
                                1.0,
                            );
                            const transfer = curImp * align * 0.85 *
                                Math.max(0.42, parentU) *
                                Math.pow(widthRatio, 0.42);
                            propagatedRaw.set(
                                parent,
                                (propagatedRaw.get(parent) ?? 0) + transfer,
                            );
                            cur = parent;
                            curImp = transfer;
                            depth++;
                        }
                    }
                }
            }

            // 4. Tiered spring integration + basis-aligned sibling follow-through
            const propCap = Math.max(0.05, 22 * dt);
            const branchDeltaV = new Map<BranchData, number>();
            for (const b of scene.branches) {
                if (b.ghost || b.points.length < 4) continue;
                const prevVel = b.tipVel ?? 0;
                let vel = prevVel;
                let push = b.tipPush ?? 0;
                const direct = baseImpulses?.get(b) ?? 0;
                const rawProp = propagatedRaw?.get(b) ?? 0;
                const prop = rawProp !== 0
                    ? Math.tanh(rawProp / propCap) * propCap
                    : 0;
                if (direct !== 0 || prop !== 0) {
                    vel = clamp(vel + direct + prop, -VEL_CLAMP, VEL_CLAMP);
                }
                if (b.parentRef) {
                    const pDv = branchDeltaV.get(b.parentRef.branch) ?? 0;
                    if (Math.abs(pDv) > 1e-4) {
                        const childBasis = branchRepBasis(
                            b,
                            Math.round((b.points.length - 1) * 0.65),
                        );
                        const parentBasis = branchRepBasis(
                            b.parentRef.branch,
                            b.parentRef.idx,
                        );
                        const align = clamp(
                            childBasis.bx * parentBasis.bx +
                                childBasis.by * parentBasis.by,
                            -1,
                            1,
                        );
                        vel = clamp(
                            vel - pDv * align * 0.18,
                            -VEL_CLAMP,
                            VEL_CLAMP,
                        );
                    }
                }
                if (Math.abs(push) > 1e-4 || Math.abs(vel) > 1e-4) {
                    const spring = resolveBranchSpringParams(b, scene.scale);
                    const accel = -spring.stiffness * push -
                        spring.damping * vel;
                    vel = clamp(vel + accel * dt, -VEL_CLAMP, VEL_CLAMP);
                    push = clamp(
                        push + vel * dt,
                        -spring.maxPush,
                        spring.maxPush,
                    );
                    if (Math.abs(push) < 0.0012 && Math.abs(vel) < 0.0012) {
                        push = 0;
                        vel = 0;
                    }
                }
                branchDeltaV.set(b, vel - prevVel);
                b.tipPush = push;
                b.tipVel = vel;
            }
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
            const leafDv = leafImpulses?.get(o);
            if (leafDv !== undefined) {
                o.vel += leafDv;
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
                        { width, runtime },
                    );
                    pointer.lastRustleSpawn = timeSec;
                }
            }
            o.vel += -o.push * 20 * dt;
            o.vel *= Math.pow(0.09, dt);
            o.push = clamp(o.push + o.vel * dt * 11, -0.28, 0.28);
            if (Math.abs(o.push) < 0.001 && Math.abs(o.vel) < 0.001) {
                o.push = 0;
                o.vel = 0;
            }
        } else {
            o.push = 0;
            o.vel = 0;
        }

        const ambientLeafSway = !reducedMotion && runtime
            ? Math.sin(runtime.ambientSimSec * 1.15 + o.phase) * 0.032 *
                windCalm
            : 0;
        const sway = reducedMotion
            ? 0
            : ambientLeafSway +
                (windEnergy > 0.002
                    ? Math.sin(timeSec * 1.85 + o.phase) * 0.044 * windEnergy
                    : 0) +
                o.push;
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

    // Layer 1.5: Diagonal light-shaft veil & unified micro-motes behind foreground branches
    if (!embedded && rawProgress > 0.72) {
        const simSec = runtime ? runtime.ambientSimSec : timeSec;
        drawLightShaftVeil(
            ctx,
            width,
            height,
            scene.scale,
            scene.side,
            palette,
            rawProgress,
            simSec,
            reducedMotion,
            embedded,
        );
        if (runtime && rawProgress >= 1) {
            stepLightMotes({
                runtime,
                scene,
                width,
                height,
                timeSec,
                dt,
                windCalm,
                gustForce: gustEnv + breezeImpulse,
                pointer,
                searchFocused,
                reducedMotion,
                embedded,
                pal: palette,
            });
            const moteFade = easeOutCubic(
                clamp((rawProgress - 0.76) / 0.24, 0, 1),
            );
            drawLightMotes(
                ctx,
                runtime,
                width,
                height,
                scene.scale,
                scene.side,
                palette,
                timeSec,
                windCalm,
                moteFade,
                reducedMotion,
            );
        }
    }

    // Layer 2: Foreground calligraphic branches (pooled offscreen dry-brush feibai when textures ready)
    const useOffscreenDryBrush = Boolean(
        activeCache &&
            !embedded &&
            scene.species !== "fern" &&
            !palette.solidSurface &&
            palette.photoStyle !== "gongbi-line" &&
            textures?.dryBrushMask,
    );
    let drewForegroundViaScratch = false;
    if (useOffscreenDryBrush && activeCache) {
        const fgBranches = scene.branches.filter((b) =>
            !b.ghost && !b.midground
        );
        if (fgBranches.length > 0) {
            const bBox = createBounds();
            for (const b of fgBranches) {
                const wpts = evalBranch(b);
                const pad = b.widthStart * 2.5 + 16 * scene.scale;
                for (const wp of wpts) {
                    expandBounds(bBox, wp.x, wp.y, pad);
                }
            }
            if (Number.isFinite(bBox.minX)) {
                const dx = Math.max(0, Math.floor(bBox.minX));
                const dy = Math.max(0, Math.floor(bBox.minY));
                const maxX = Math.min(width, Math.ceil(bBox.maxX));
                const maxY = Math.min(height, Math.ceil(bBox.maxY));
                const dw = maxX - dx;
                const dh = maxY - dy;
                if (dw >= 2 && dh >= 2) {
                    const scratchDpr = activeCache.dpr;
                    const scratch = acquireBranchScratch(
                        activeCache,
                        Math.ceil(width * scratchDpr),
                        Math.ceil(height * scratchDpr),
                    );
                    if (scratch) {
                        const sctx = scratch.ctx;
                        sctx.setTransform(scratchDpr, 0, 0, scratchDpr, 0, 0);
                        sctx.clearRect(dx, dy, dw, dh);
                        for (const b of fgBranches) {
                            drawTaperedBranch(
                                sctx,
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
                                true,
                            );
                        }
                        const compactViewport = width < 768;
                        for (const b of fgBranches) {
                            if (
                                compactViewport &&
                                b.parentRef !== null &&
                                !b.isContinuation
                            ) {
                                continue;
                            }
                            applyBranchDryBrushStrokes(
                                sctx,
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
                                textures?.dryBrushProfile,
                            );
                        }
                        ctx.drawImage(
                            scratch.canvas,
                            dx * scratchDpr,
                            dy * scratchDpr,
                            dw * scratchDpr,
                            dh * scratchDpr,
                            dx,
                            dy,
                            dw,
                            dh,
                        );
                        drewForegroundViaScratch = true;
                    }
                }
            }
        }
    }
    if (!drewForegroundViaScratch) {
        drawBranchesWhere((b) => !b.ghost && !b.midground);
    }

    // Layer 3: Foreground botanical ornaments
    for (const item of activeOrns) {
        if (!item.o.ghost && !item.o.midground) {
            if (
                palette.isDark &&
                !embedded &&
                (!palette.overPhoto || palette.photoStyle === "silk-wash") &&
                !palette.solidSurface &&
                item.o.tint === "accent"
            ) {
                const orn = item.o;
                const skipHalo = orn.kind === "fernPinna" ||
                    orn.kind === "fernCrozier";
                if (!skipHalo) {
                    const compactHalo = width < 768;
                    const haloRadius = (orn.kind === "eucalyptus"
                        ? orn.rx * 1.3
                        : ("size" in orn ? orn.size : 24) * 1.65) *
                        (compactHalo ? 0.78 : 1);
                    const haloX = orn.kind === "eucalyptus"
                        ? item.wx +
                            Math.cos(item.angle) * (orn.stemLen + orn.rx * 0.8)
                        : item.wx;
                    const haloY = orn.kind === "eucalyptus"
                        ? item.wy +
                            Math.sin(item.angle) * (orn.stemLen + orn.rx * 0.8)
                        : item.wy;
                    const peakAlpha = (orn.kind === "eucalyptus"
                        ? 0.08
                        : orn.kind === "mapleLeaf"
                        ? 0.18
                        : 0.24) * (compactHalo ? 0.72 : 1) *
                        (palette.overPhoto ? 0.68 : 1);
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

    if (!embedded) {
        const pDecay = Math.exp(-12 * dt);
        pointer.vx *= pDecay;
        pointer.vy *= pDecay;
    }

    // Layer 5: 3D-tumbling drifters (single-leaf ambient relay with breathing gap + interactive/resonance)
    if (!reducedMotion && !embedded && rawProgress >= 1) {
        const ambientEnded = drawDrifters(
            ctx,
            scene,
            drifters,
            width,
            height,
            timeSec,
            dt,
            palette,
            gustEnv + breezeImpulse,
            searchFocused,
        );
        if (ambientEnded && runtime) {
            const jitter =
                (((Math.floor(timeSec * 7) + frameSeq) * 0.6180339) % 1 + 1) %
                1;
            runtime.nextAmbientDriftSec = timeSec + 1.8 + jitter * 1.4;
        }
        if (!searchFocused) {
            const ambientCount = drifters.filter((d) => d.ambient).length;
            const readyByRuntime = runtime
                ? (runtime.nextAmbientDriftSec < -100 ||
                    timeSec >= runtime.nextAmbientDriftSec)
                : true;
            if (
                ambientCount === 0 &&
                drifters.length < 2 &&
                readyByRuntime &&
                timeSec - nextDriftSpawn > 2.2
            ) {
                spawnDrifter(
                    scene,
                    drifters,
                    timeSec,
                    windCalm,
                    frameSeq,
                    null,
                    { ambient: true, width, runtime },
                );
                nextDriftSpawn = timeSec;
                if (runtime) runtime.nextAmbientDriftSec = -999;
            }
        }
    }

    // Layer 6: Micro-ecology visitors & tasks-cleared reward blooms
    if (!embedded && runtime) {
        const hasDew = Boolean(
            scene.visitorAnchor &&
                (scene.visitorAnchor.kind === "dew-or-firefly" ||
                    (scene.visitorAnchor.kind === "damselfly" &&
                        scene.visitorAnchor.dew)),
        );
        if (
            (!scene.visitorAnchor ||
                scene.visitorAnchor.kind === "dew-or-firefly") &&
            runtime.visitorMode !== "perched"
        ) {
            runtime.visitorMode = "perched";
        }
        if (
            (!hasDew || palette.isDark) &&
            runtime.dewState !== "hanging"
        ) {
            runtime.dewState = "hanging";
        }
    }
    if (!embedded && runtime && rawProgress > 0.78) {
        const visFade = easeOutCubic(clamp((rawProgress - 0.78) / 0.22, 0, 1));
        const facingRight = scene.side === "left" && !legacyMirrorLeft;
        const flyDir = facingRight ? 1 : -1;
        const renderDewAnchor = (dew: {
            readonly branch: BranchData;
            readonly idx: number;
            readonly tipOffsetX: number;
            readonly tipOffsetY: number;
            readonly ornament?: import("./types.ts").FernPinnaOrnament |
                import("./types.ts").EucalyptusOrnament;
        }) => {
            if (palette.isDark) return;
            const dewAnchorPt = evalBranch(dew.branch)[dew.idx];
            let tipX = dewAnchorPt.x + dew.tipOffsetX;
            let tipY = dewAnchorPt.y + dew.tipOffsetY;
            if (dew.ornament) {
                const matched = dewMatchedItem ??
                    activeOrns.find((item) => item.o === dew.ornament);
                if (matched) {
                    const local = evalDewOrnamentTipLocal(dew.ornament);
                    const cosA = Math.cos(matched.angle);
                    const sinA = Math.sin(matched.angle);
                    tipX = matched.wx + local.x * cosA - local.y * sinA;
                    tipY = matched.wy + local.x * sinA + local.y * cosA;
                }
            }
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
        };

        if (scene.visitorAnchor) {
            const va = scene.visitorAnchor;
            const resolveSlot = (
                perches: readonly import("./types.ts").VisitorPerchSlot[] |
                    undefined,
                idx: number,
            ) => {
                if (perches && perches.length > 0) {
                    const safeIdx = ((idx % perches.length) + perches.length) %
                        perches.length;
                    return { slot: perches[safeIdx], safeIdx };
                }
                return {
                    slot: { branch: va.branch, idx: va.idx },
                    safeIdx: 0,
                };
            };
            const resolveDewTip = (dew: {
                readonly branch: BranchData;
                readonly idx: number;
                readonly tipOffsetX: number;
                readonly tipOffsetY: number;
                readonly ornament?: import("./types.ts").FernPinnaOrnament |
                    import("./types.ts").EucalyptusOrnament;
            }) => {
                const dewAnchorPt = evalBranch(dew.branch)[dew.idx];
                let tipX = dewAnchorPt.x + dew.tipOffsetX;
                let tipY = dewAnchorPt.y + dew.tipOffsetY;
                if (dew.ornament) {
                    const matched = dewMatchedItem ??
                        activeOrns.find((item) => item.o === dew.ornament);
                    if (matched) {
                        const local = evalDewOrnamentTipLocal(dew.ornament);
                        const cosA = Math.cos(matched.angle);
                        const sinA = Math.sin(matched.angle);
                        tipX = matched.wx + local.x * cosA - local.y * sinA;
                        tipY = matched.wy + local.x * sinA + local.y * cosA;
                    }
                }
                return { tipX, tipY };
            };

            const canAutoRoam = !reducedMotion && !searchFocused &&
                rawProgress >= 1 && runtime.visitorMode === "perched";
            const roamMinGap = width < 768 ? 34 : 20;
            const roamSpan = width < 768 ? 16 : 8;
            if (canAutoRoam && runtime.nextRoamSec < -100) {
                runtime.nextRoamSec = timeSec + (width < 768 ? 22 : 11.5);
            }

            if (va.kind === "sparrow") {
                const perches = va.perches;
                const { slot: curSlot, safeIdx: curIdx } = resolveSlot(
                    perches,
                    runtime.visitorPerchIdx,
                );
                const { slot: tgtSlot } = resolveSlot(
                    perches,
                    runtime.roamTargetPerchIdx,
                );
                const curPt = evalBranch(curSlot.branch)[curSlot.idx];
                const tgtPt = evalBranch(tgtSlot.branch)[tgtSlot.idx];

                if (
                    canAutoRoam && !palette.isDark &&
                    timeSec >= runtime.nextRoamSec
                ) {
                    const count = perches?.length ?? 1;
                    const nextIdx = count > 1 ? (curIdx + 1) % count : 0;
                    const { slot: nextSlot } = resolveSlot(perches, nextIdx);
                    const nextPt = evalBranch(nextSlot.branch)[nextSlot.idx];
                    runtime.visitorMode = "roaming";
                    runtime.roamKind = "hop";
                    runtime.visitorStateStartSec = timeSec;
                    runtime.roamFromX = curPt.x;
                    runtime.roamFromY = curPt.y;
                    runtime.roamWaypointX = (curPt.x + nextPt.x) * 0.5;
                    runtime.roamWaypointY = Math.min(curPt.y, nextPt.y) -
                        26 * scene.scale;
                    runtime.roamTargetPerchIdx = nextIdx;
                    runtime.roamDurSec = resolveVisitorRoamDuration(
                        "sparrow",
                        Math.hypot(nextPt.x - curPt.x, nextPt.y - curPt.y),
                        scene.scale,
                    );
                    runtime.roamDidMidAction = false;
                    applyLandingImpulse(curSlot.branch, 0.75);
                }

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
                        kind: "sparrow",
                        px: curPt.x,
                        py: curPt.y,
                        roamTargetX: tgtPt.x,
                        roamTargetY: tgtPt.y,
                        scareSpeed: 30,
                        scareDist: 96,
                        departVx: 235,
                        departVy: -155,
                        departDur: 1.15,
                        departFadeDur: 1.05,
                        returnEnd: 18,
                        returnShow: 16.5,
                        arcDx: 52,
                        arcDy: 34,
                        arcLift: 10,
                        returnFadeMul: 1.6,
                        returnFlapUntil: 0.62,
                        trackPerchedPos: true,
                        onRoamLand: () => {
                            scheduleNextRoam(
                                runtime,
                                timeSec,
                                frameSeq,
                                roamMinGap,
                                roamSpan,
                            );
                            applyLandingImpulse(tgtSlot.branch, 1.35);
                            if (scene.isSnowSeason) {
                                runtime.plumSnowBurstStartSec = timeSec;
                            } else if (drifters.length < 2 && !searchFocused) {
                                const branchOrn = scene.ornaments.find((o) =>
                                    !o.ghost && o.branch === tgtSlot.branch
                                ) ?? null;
                                spawnDrifter(
                                    scene,
                                    drifters,
                                    timeSec,
                                    windCalm,
                                    frameSeq,
                                    branchOrn,
                                    { ambient: true, width, runtime },
                                );
                            }
                        },
                        onReturnLand: () =>
                            scheduleNextRoam(
                                runtime,
                                timeSec,
                                frameSeq,
                                roamMinGap,
                                roamSpan,
                            ),
                        stepDepart: (dAge) => {
                            const lift = dAge < 0.35 ? -95 * dt : -24 * dt;
                            runtime.visitorVx += 95 * flyDir * dt;
                            runtime.visitorVy += lift;
                            runtime.visitorX += runtime.visitorVx *
                                scene.scale * dt;
                            runtime.visitorY += runtime.visitorVy *
                                scene.scale * dt;
                        },
                        isDepartFlapping: (dAge) =>
                            dAge < 0.45 || Math.floor(dAge * 5) % 2 === 0,
                        draw: (
                            x,
                            y,
                            alpha,
                            flapping,
                            _departing,
                            flightFacing,
                            pitch,
                        ) =>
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
                                flightFacing ?? facingRight,
                                runtime.ambientSimSec,
                                palette.isDark,
                                pitch ?? 0,
                            ),
                    },
                );
                if (va.blossomAnchor) {
                    const bPt = evalBranch(va.blossomAnchor.branch)[
                        va.blossomAnchor.idx
                    ];
                    const snowBurst = inTimeWindow(
                            timeSec,
                            runtime.plumSnowBurstStartSec,
                            2.2,
                        )
                        ? Math.sin(
                            ((timeSec - runtime.plumSnowBurstStartSec) / 2.2) *
                                Math.PI,
                        )
                        : 0;
                    drawPlumCompanion(
                        ctx,
                        bPt.x,
                        bPt.y,
                        scene.scale,
                        visFade,
                        palette,
                        runtime.ambientSimSec,
                        gustEnv + breezeImpulse,
                        Boolean(scene.isSnowSeason),
                        reducedMotion,
                        {
                            sparrowX: runtime.visitorX,
                            sparrowY: runtime.visitorY,
                            snowBurst,
                        },
                    );
                }
            } else if (va.kind === "dragonfly") {
                const perches = va.perches;
                const { slot: curSlot, safeIdx: curIdx } = resolveSlot(
                    perches,
                    runtime.visitorPerchIdx,
                );
                const { slot: tgtSlot } = resolveSlot(
                    perches,
                    runtime.roamTargetPerchIdx,
                );
                const curPt = evalBranch(curSlot.branch)[curSlot.idx];
                const tgtPt = evalBranch(tgtSlot.branch)[tgtSlot.idx];

                if (
                    canAutoRoam && !palette.isDark &&
                    timeSec >= runtime.nextRoamSec
                ) {
                    const nearDrifter = drifters.find((d) =>
                        Math.hypot(d.x - curPt.x, d.y - curPt.y) <
                            150 * scene.scale
                    );
                    const count = perches?.length ?? 1;
                    const nextIdx = gustEnv > 0.25 && !nearDrifter
                        ? curIdx
                        : (count > 1 ? (curIdx + 1) % count : 0);
                    const { slot: nextSlot } = resolveSlot(perches, nextIdx);
                    const nextPt = evalBranch(nextSlot.branch)[nextSlot.idx];
                    runtime.visitorMode = "roaming";
                    runtime.roamKind = "gust-hover";
                    runtime.visitorStateStartSec = timeSec;
                    runtime.roamFromX = curPt.x;
                    runtime.roamFromY = curPt.y;
                    runtime.roamWaypointX = nearDrifter
                        ? (curPt.x + nearDrifter.x) * 0.5
                        : curPt.x - 36 * flyDir * scene.scale;
                    runtime.roamWaypointY = nearDrifter
                        ? Math.min(curPt.y, nearDrifter.y) - 18 * scene.scale
                        : curPt.y - 34 * scene.scale;
                    runtime.roamTargetPerchIdx = nextIdx;
                    runtime.roamDurSec = resolveVisitorRoamDuration(
                        "dragonfly",
                        Math.hypot(nextPt.x - curPt.x, nextPt.y - curPt.y),
                        scene.scale,
                    );
                    runtime.roamDidMidAction = false;
                }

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
                        kind: "dragonfly",
                        px: curPt.x,
                        py: curPt.y,
                        roamTargetX: tgtPt.x,
                        roamTargetY: tgtPt.y,
                        scareSpeed: 26,
                        scareDist: 92,
                        departVx: 280,
                        departVy: -125,
                        departDur: 1.0,
                        departFadeDur: 0.90,
                        returnEnd: 16,
                        returnShow: 14.5,
                        arcDx: 48,
                        arcDy: 28,
                        arcLift: 8,
                        returnFadeMul: 1.6,
                        returnFlapUntil: 0.78,
                        trackPerchedPos: true,
                        onRoamLand: () => {
                            scheduleNextRoam(
                                runtime,
                                timeSec,
                                frameSeq,
                                roamMinGap,
                                roamSpan,
                            );
                            applyLandingImpulse(tgtSlot.branch, 0.55);
                        },
                        onReturnLand: () =>
                            scheduleNextRoam(
                                runtime,
                                timeSec,
                                frameSeq,
                                roamMinGap,
                                roamSpan,
                            ),
                        stepDepart: (dAge) => {
                            runtime.visitorVx += 110 * flyDir * dt;
                            runtime.visitorVy +=
                                (dAge < 0.3 ? -65 : 16) * dt;
                            runtime.visitorX += runtime.visitorVx *
                                scene.scale * dt;
                            runtime.visitorY += runtime.visitorVy *
                                scene.scale * dt;
                        },
                        isDepartFlapping: () => true,
                        draw: (
                            x,
                            y,
                            alpha,
                            flapping,
                            _departing,
                            flightFacing,
                            pitch,
                        ) =>
                            drawDragonfly(
                                ctx,
                                x,
                                y,
                                scene.scale,
                                alpha,
                                palette,
                                flapping,
                                timeSec,
                                reducedMotion,
                                flightFacing ?? facingRight,
                                runtime.ambientSimSec,
                                pitch ?? 0,
                            ),
                    },
                );
            } else if (va.kind === "butterfly") {
                const perches = va.perches;
                const { slot: curSlot, safeIdx: curIdx } = resolveSlot(
                    perches,
                    runtime.visitorPerchIdx,
                );
                const { slot: tgtSlot } = resolveSlot(
                    perches,
                    runtime.roamTargetPerchIdx,
                );
                const curBase = evalBranch(curSlot.branch)[curSlot.idx];
                const curAng = curBase.angle +
                    (curSlot.angleOffset ?? va.angleOffset);
                const curSize = curSlot.leafSize ?? va.leafSize;
                const curPx = curBase.x + Math.cos(curAng) * curSize * 0.62;
                const curPy = curBase.y + Math.sin(curAng) * curSize * 0.62;

                const tgtBase = evalBranch(tgtSlot.branch)[tgtSlot.idx];
                const tgtAng = tgtBase.angle +
                    (tgtSlot.angleOffset ?? va.angleOffset);
                const tgtSize = tgtSlot.leafSize ?? va.leafSize;
                const tgtPx = tgtBase.x + Math.cos(tgtAng) * tgtSize * 0.62;
                const tgtPy = tgtBase.y + Math.sin(tgtAng) * tgtSize * 0.62;

                if (
                    !reducedMotion && !palette.isDark &&
                    runtime.visitorMode === "perched" &&
                    drifters.some((d) =>
                        Math.hypot(d.x - curPx, d.y - curPy) <
                            130 * scene.scale
                    )
                ) {
                    runtime.butterflyWaveUntilSec = Math.max(
                        runtime.butterflyWaveUntilSec,
                        timeSec + 1.8,
                    );
                }

                if (
                    canAutoRoam && !palette.isDark &&
                    timeSec >= runtime.nextRoamSec
                ) {
                    const count = perches?.length ?? 1;
                    const nextIdx = count > 1 ? (curIdx + 1) % count : 0;
                    const { slot: nextSlot } = resolveSlot(perches, nextIdx);
                    const nBase = evalBranch(nextSlot.branch)[nextSlot.idx];
                    const nAng = nBase.angle +
                        (nextSlot.angleOffset ?? va.angleOffset);
                    const nSize = nextSlot.leafSize ?? va.leafSize;
                    const nPx = nBase.x + Math.cos(nAng) * nSize * 0.62;
                    const nPy = nBase.y + Math.sin(nAng) * nSize * 0.62;
                    runtime.visitorMode = "roaming";
                    runtime.roamKind = "hop";
                    runtime.visitorStateStartSec = timeSec;
                    runtime.roamFromX = curPx;
                    runtime.roamFromY = curPy;
                    runtime.roamWaypointX = (curPx + nPx) * 0.5;
                    runtime.roamWaypointY = Math.min(curPy, nPy) -
                        32 * scene.scale;
                    runtime.roamTargetPerchIdx = nextIdx;
                    runtime.roamDurSec = resolveVisitorRoamDuration(
                        "butterfly",
                        Math.hypot(nPx - curPx, nPy - curPy),
                        scene.scale,
                    );
                    runtime.roamDidMidAction = false;
                }

                const waveBoost = !palette.isDark &&
                    timeSec <= runtime.butterflyWaveUntilSec;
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
                        kind: "butterfly",
                        px: curPx,
                        py: curPy,
                        roamTargetX: tgtPx,
                        roamTargetY: tgtPy,
                        scareSpeed: 24,
                        scareDist: 88,
                        departVx: 105,
                        departVy: -68,
                        departDur: 1.85,
                        departFadeDur: 1.65,
                        returnEnd: 16,
                        returnShow: 14.5,
                        arcDx: 34,
                        arcDy: 26,
                        arcLift: 12,
                        returnFadeMul: 1.5,
                        returnFlapUntil: 0.85,
                        trackPerchedPos: true,
                        onRoamLand: () => {
                            scheduleNextRoam(
                                runtime,
                                timeSec,
                                frameSeq,
                                roamMinGap,
                                roamSpan,
                            );
                            applyLandingImpulse(
                                tgtSlot.branch,
                                0.45,
                                tgtSlot.ornament,
                            );
                        },
                        onReturnLand: () =>
                            scheduleNextRoam(
                                runtime,
                                timeSec,
                                frameSeq,
                                roamMinGap,
                                roamSpan,
                            ),
                        stepDepart: (dAge) => {
                            runtime.visitorVy -= 14 * dt;
                            runtime.visitorX += (runtime.visitorVx +
                                Math.sin(dAge * 4.2) * 28) * scene.scale * dt;
                            runtime.visitorY += (runtime.visitorVy +
                                Math.cos(dAge * 3.6) * 18) * scene.scale * dt;
                        },
                        isDepartFlapping: () => true,
                        draw: (
                            x,
                            y,
                            alpha,
                            flying,
                            departing,
                            flightFacing,
                            pitch,
                        ) =>
                            drawButterfly(
                                ctx,
                                x,
                                y,
                                departing ? -0.4 : curAng,
                                scene.scale,
                                alpha,
                                palette,
                                flying,
                                timeSec,
                                reducedMotion,
                                flightFacing ?? facingRight,
                                runtime.ambientSimSec,
                                {
                                    resting: palette.isDark,
                                    waveBoost,
                                    pitch: pitch ?? 0,
                                },
                            ),
                    },
                );
            } else if (va.kind === "dew-or-firefly") {
                if (va.silkThread) {
                    const ptA = evalBranch(va.silkThread.branchA)[
                        va.silkThread.idxA
                    ];
                    const ptB = evalBranch(va.silkThread.branchB)[
                        va.silkThread.idxB
                    ];
                    const threadVel =
                        Math.abs(va.silkThread.branchA.tipVel ?? 0) +
                        Math.abs(va.silkThread.branchB.tipVel ?? 0);
                    if (!reducedMotion && (gustEnv > 0.35 || threadVel > 0.45)) {
                        runtime.silkSparkStartSec = timeSec;
                    }
                    if (
                        !palette.isDark &&
                        !reducedMotion &&
                        runtime.dewState === "hanging" &&
                        runtime.dewStateStartSec > -100 &&
                        timeSec - runtime.dewStateStartSec > 4.0 &&
                        (gustEnv > 0.52 || threadVel > 1.2)
                    ) {
                        runtime.dewState = "falling";
                        runtime.dewStateStartSec = timeSec;
                        runtime.dewFallDist = 0;
                    }
                    const sparkBoost = inTimeWindow(
                            timeSec,
                            runtime.silkSparkStartSec,
                            1.6,
                        )
                        ? Math.sin(
                            ((timeSec - runtime.silkSparkStartSec) / 1.6) *
                                Math.PI,
                        )
                        : 0;
                    drawMorningSilkThread(
                        ctx,
                        ptA.x,
                        ptA.y,
                        ptB.x,
                        ptB.y,
                        scene.scale,
                        palette,
                        runtime.ambientSimSec,
                        gustEnv + breezeImpulse,
                        visFade,
                        reducedMotion,
                        sparkBoost,
                    );
                }
                renderDewAnchor(va);
            } else if (va.kind === "damselfly") {
                const perches = va.perches;
                const { slot: curSlot, safeIdx: curIdx } = resolveSlot(
                    perches,
                    runtime.visitorPerchIdx,
                );
                const { slot: tgtSlot } = resolveSlot(
                    perches,
                    runtime.roamTargetPerchIdx,
                );
                const curPt = evalBranch(curSlot.branch)[curSlot.idx];
                const tgtPt = evalBranch(tgtSlot.branch)[tgtSlot.idx];

                if (
                    canAutoRoam && !palette.isDark &&
                    timeSec >= runtime.nextRoamSec
                ) {
                    const count = perches?.length ?? 1;
                    const nextIdx = count > 1 ? (curIdx + 1) % count : 0;
                    const { slot: nextSlot } = resolveSlot(perches, nextIdx);
                    const nextPt = evalBranch(nextSlot.branch)[nextSlot.idx];
                    const dewRipe = Boolean(
                        va.dew &&
                            runtime.dewState === "hanging" &&
                            runtime.dewStateStartSec > -100 &&
                            timeSec - runtime.dewStateStartSec >= 9.0,
                    );
                    runtime.visitorMode = "roaming";
                    runtime.visitorStateStartSec = timeSec;
                    runtime.roamFromX = curPt.x;
                    runtime.roamFromY = curPt.y;
                    runtime.roamTargetPerchIdx = nextIdx;
                    runtime.roamDidMidAction = false;
                    if (dewRipe && va.dew) {
                        const { tipX, tipY } = resolveDewTip(va.dew);
                        runtime.roamKind = "dew-touch";
                        runtime.roamWaypointX = tipX;
                        runtime.roamWaypointY = tipY - 8 * scene.scale;
                        const dDew = Math.hypot(tipX - curPt.x, tipY - curPt.y) +
                            Math.hypot(nextPt.x - tipX, nextPt.y - tipY);
                        runtime.roamDurSec = resolveVisitorRoamDuration(
                            "damselfly",
                            dDew,
                            scene.scale,
                        );
                    } else {
                        runtime.roamKind = "hop";
                        runtime.roamWaypointX = (curPt.x + nextPt.x) * 0.5;
                        runtime.roamWaypointY = Math.min(curPt.y, nextPt.y) -
                            24 * scene.scale;
                        runtime.roamDurSec = resolveVisitorRoamDuration(
                            "damselfly",
                            Math.hypot(nextPt.x - curPt.x, nextPt.y - curPt.y),
                            scene.scale,
                        );
                    }
                }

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
                        kind: "damselfly",
                        px: curPt.x,
                        py: curPt.y,
                        roamTargetX: tgtPt.x,
                        roamTargetY: tgtPt.y,
                        scareSpeed: 24,
                        scareDist: 86,
                        departVx: 175,
                        departVy: -92,
                        departDur: 1.30,
                        departFadeDur: 1.15,
                        returnEnd: 16,
                        returnShow: 14.5,
                        arcDx: 38,
                        arcDy: 24,
                        arcLift: 8,
                        returnFadeMul: 1.5,
                        returnFlapUntil: 0.78,
                        trackPerchedPos: true,
                        onRoamMid: () => {
                            if (
                                runtime.roamKind === "dew-touch" && va.dew &&
                                !palette.isDark &&
                                runtime.dewState === "hanging"
                            ) {
                                runtime.dewState = "falling";
                                runtime.dewStateStartSec = timeSec;
                                runtime.dewFallDist = 0;
                                applyLandingImpulse(va.dew.branch, 0.55);
                            }
                        },
                        onRoamLand: () => {
                            scheduleNextRoam(
                                runtime,
                                timeSec,
                                frameSeq,
                                roamMinGap,
                                roamSpan,
                            );
                            applyLandingImpulse(tgtSlot.branch, 0.42);
                        },
                        onReturnLand: () =>
                            scheduleNextRoam(
                                runtime,
                                timeSec,
                                frameSeq,
                                roamMinGap,
                                roamSpan,
                            ),
                        stepDepart: (dAge) => {
                            runtime.visitorVx += 56 * flyDir * dt;
                            runtime.visitorVy +=
                                (dAge < 0.35 ? -44 : 10) * dt;
                            runtime.visitorX += runtime.visitorVx *
                                scene.scale * dt;
                            runtime.visitorY += runtime.visitorVy *
                                scene.scale * dt;
                        },
                        isDepartFlapping: () => true,
                        draw: (
                            x,
                            y,
                            alpha,
                            flapping,
                            _departing,
                            flightFacing,
                            pitch,
                        ) =>
                            drawDamselfly(
                                ctx,
                                x,
                                y,
                                scene.scale,
                                alpha,
                                palette,
                                flapping,
                                timeSec,
                                reducedMotion,
                                flightFacing ?? facingRight,
                                runtime.ambientSimSec,
                                pitch ?? 0,
                            ),
                    },
                );
                if (va.dew) {
                    renderDewAnchor(va.dew);
                }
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

    if (params.softClearRect && !embedded) {
        drawSoftClearanceFeather(ctx, params.softClearRect, width, height);
    }

    return nextDriftSpawn;
}

function drawSoftClearanceFeather(
    ctx: CanvasRenderingContext2D,
    rect: BotanicalSoftClearRect,
    width: number,
    height: number,
): void {
    if (rect.width <= 4 || rect.height <= 4 || width <= 0 || height <= 0) {
        return;
    }
    const padX = 28;
    const padY = 24;
    const cx = rect.x + rect.width * 0.5;
    const cy = rect.y + rect.height * 0.5;
    const rx = Math.max(12, rect.width * 0.5 + padX);
    const ry = Math.max(12, rect.height * 0.5 + padY);
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    fillRadialWash(ctx, 0, 0, 0, 0, 0, rx, [
        [0, "rgba(0,0,0,0.46)"],
        [0.56, "rgba(0,0,0,0.44)"],
        [0.82, "rgba(0,0,0,0.20)"],
        [1, "rgba(0,0,0,0)"],
    ]);
    ctx.restore();
}
