import { hashFnv1a, resolveBotanicalSpecies } from "../solar-terms.ts";
import type {
    BotanicalArchetype,
    BotanicalRuntimeState,
    BotanicalScene,
    BotanicalViewportMetrics,
    BranchData,
    BranchParentRef,
    BranchSample,
    BranchSpringParams,
    ConcreteBotanicalSpecies,
    Drifter,
    EucalyptusOrnament,
    FernPinnaOrnament,
    Point2D,
    WorldSample,
} from "./types.ts";

export { hashFnv1a as hashString, resolveBotanicalSpecies };

export interface MutableBounds {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

export function createBounds(): MutableBounds {
    return {
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
    };
}

export function expandBounds(
    b: MutableBounds,
    x: number,
    y: number,
    pad = 0,
): void {
    if (x - pad < b.minX) b.minX = x - pad;
    if (x + pad > b.maxX) b.maxX = x + pad;
    if (y - pad < b.minY) b.minY = y - pad;
    if (y + pad > b.maxY) b.maxY = y + pad;
}

export function inTimeWindow(
    timeSec: number,
    startSec: number,
    durationSec: number,
): boolean {
    return durationSec > 0 && timeSec >= startSec &&
        timeSec <= startSec + durationSec;
}

export function lerpPoint(
    a: Point2D,
    b: Point2D,
    t: number,
    dx = 0,
    dy = 0,
): Point2D {
    return { x: lerp(a.x, b.x, t) + dx, y: lerp(a.y, b.y, t) + dy };
}

export function branchIndex(branch: BranchData, u: number): number {
    return Math.round(u * (branch.points.length - 1));
}

export function branchTime(branch: BranchData, u: number, offset = 0): number {
    return lerp(branch.t0, branch.t1, u) + offset;
}

export function evalFernPinnaPoint(
    o: FernPinnaOrnament,
    t: number,
    len = o.len,
): Point2D {
    const foldKick = o.profile && t > 0.44
        ? Math.sin((t - 0.44) * Math.PI * 1.1) * len * 0.04 * o.side
        : 0;
    return {
        x: t * len,
        y: o.curve * len * Math.pow(t, 1.55) +
            o.whip * len * Math.sin(t * Math.PI) * t +
            foldKick,
    };
}

export function evalDewOrnamentTipLocal(
    o: FernPinnaOrnament | EucalyptusOrnament,
): Point2D {
    if (o.kind === "fernPinna") return evalFernPinnaPoint(o, 0.96);
    return {
        x: o.stemLen + o.rx * 1.98,
        y: 0,
    };
}

const GUST_ENV_NORM_PEAK = Math.pow(0.27, 0.72) * Math.pow(0.73, 1.95);

export function createBotanicalRuntimeState(): BotanicalRuntimeState {
    return {
        breezeImpulseStartSec: -999,
        breezeImpulseStrength: 0,
        awakened: false,
        awakenStartSec: -999,
        haloPulseStartSec: -999,
        visitorMode: "perched",
        visitorStateStartSec: -999,
        visitorX: 0,
        visitorY: 0,
        visitorVx: 0,
        visitorVy: 0,
        visitorPerchIdx: 0,
        roamKind: "hop",
        roamFromX: 0,
        roamFromY: 0,
        roamWaypointX: 0,
        roamWaypointY: 0,
        roamTargetPerchIdx: 0,
        roamDurSec: 0,
        roamDidMidAction: false,
        nextRoamSec: -999,
        silkSparkStartSec: -999,
        butterflyWaveUntilSec: -999,
        plumSnowBurstStartSec: -999,
        dewState: "hanging",
        dewStateStartSec: -999,
        dewFallDist: 0,
        dewImpactX: 0,
        dewImpactY: 0,
        fireflyBoostStartSec: -999,
        gustStartSec: -999,
        gustDurationSec: 4.8,
        gustStrength: 0,
        gustCount: 0,
        nextGustSec: -999,
        lastInteractionSec: -999,
        windPos: 0,
        windVel: 0,
        fireflySimSec: 0,
        ambientSimSec: 0,
        nextAmbientDriftSec: -999,
        lightMotes: [],
        nextLightMoteSec: -999,
        lightMoteSeq: 0,
    };
}

export function evalBranchBendBasis(
    angle: number,
): { readonly bx: number; readonly by: number } {
    const rawX = -Math.sin(angle) * 0.65 + 0.35;
    const rawY = Math.cos(angle) * 0.65;
    const len = Math.hypot(rawX, rawY) || 1;
    return { bx: rawX / len, by: rawY / len };
}

export function resolveBranchSpringParams(
    branch: BranchData,
    scale: number,
): BranchSpringParams {
    const ghostScale = branch.ghost ? 0.45 : 1.0;
    const normW = branch.widthStart / Math.max(0.5, scale);
    if (branch.brushStyle === "iron-plum" && normW >= 4.0) {
        return {
            stiffness: 12.0,
            damping: 4.0,
            maxPush: 0.70,
            ambientWeight: 0.25 * ghostScale,
        };
    }
    if (normW >= 4.5) {
        return {
            stiffness: 9.0,
            damping: 3.3,
            maxPush: 0.55,
            ambientWeight: 0.38 * ghostScale,
        };
    }
    if (normW >= 2.0) {
        return {
            stiffness: 14.5,
            damping: 3.9,
            maxPush: 0.90,
            ambientWeight: 0.72 * ghostScale,
        };
    }
    return {
        stiffness: 19.0,
        damping: 4.3,
        maxPush: 1.10,
        ambientWeight: 1.0 * ghostScale,
    };
}

export function isBotanicalAmbientEnabled(params: {
    rawProgress: number;
    reducedMotion: boolean;
    embedded: boolean;
    dormant?: boolean;
    searchFocused?: boolean;
    pageHidden?: boolean;
}): boolean {
    return !params.embedded && !params.reducedMotion && !params.dormant &&
        !params.searchFocused && !params.pageHidden && params.rawProgress >= 1;
}

export function evalGustEnvelope(
    runtime: BotanicalRuntimeState | undefined,
    timeSec: number,
    windCalm: number,
    reducedMotion = false,
): number {
    if (!runtime || reducedMotion || runtime.gustDurationSec <= 0) return 0;
    if (
        timeSec < runtime.gustStartSec ||
        timeSec > runtime.gustStartSec + runtime.gustDurationSec
    ) {
        return 0;
    }
    const u = clamp(
        (timeSec - runtime.gustStartSec) /
            Math.max(0.1, runtime.gustDurationSec),
        0,
        1,
    );
    const raw = Math.pow(u, 0.72) * Math.pow(1 - u, 1.95);
    return Math.min(1, raw / GUST_ENV_NORM_PEAK) * runtime.gustStrength *
        windCalm;
}

export function stepBotanicalWindSpring(
    runtime: BotanicalRuntimeState,
    dt: number,
    reducedMotion: boolean,
): number {
    if (reducedMotion) {
        runtime.windPos = 0;
        runtime.windVel = 0;
        return 0;
    }
    const current = runtime.windPos;
    if (
        Math.abs(runtime.windPos) > 1e-4 || Math.abs(runtime.windVel) > 1e-4
    ) {
        const stiffness = 13.0;
        const damping = 3.0;
        const accel = -stiffness * runtime.windPos -
            damping * runtime.windVel;
        runtime.windVel = clamp(runtime.windVel + accel * dt, -6.5, 6.5);
        runtime.windPos = clamp(
            runtime.windPos + runtime.windVel * dt,
            -1.6,
            1.6,
        );
        if (
            Math.abs(runtime.windPos) < 0.0015 &&
            Math.abs(runtime.windVel) < 0.0015
        ) {
            runtime.windPos = 0;
            runtime.windVel = 0;
        }
    }
    return current;
}

export type FlyingVisitorKind =
    | "sparrow"
    | "dragonfly"
    | "butterfly"
    | "damselfly";

/**
 * Computes natural distance-aware roam duration per species so short hops feel
 * brisk and longer flights glide without fixed-duration warp or sluggishness.
 */
export function resolveVisitorRoamDuration(
    kind: FlyingVisitorKind,
    distPx: number,
    scale: number,
): number {
    const s = Math.max(0.45, scale);
    const normD = Math.max(0, distPx) / s;
    switch (kind) {
        case "sparrow":
            return clamp(0.28 + normD / 420, 0.30, 0.58);
        case "dragonfly":
            return clamp(0.42 + normD / 340, 0.45, 1.10);
        case "butterfly":
            return clamp(0.90 + normD / 140, 0.95, 2.15);
        case "damselfly":
            return clamp(0.55 + normD / 240, 0.60, 1.30);
    }
}

/**
 * Species-specific kinematic easing for perch-to-perch flights:
 * - sparrow: quick takeoff burst + soft landing settle (easeOutQuad)
 * - dragonfly: dart -> brief mid-air hover -> dart settle
 * - butterfly: smooth sinusoidal glide (easeInOutSine)
 * - damselfly: graceful cubic arc (easeInOutCubic)
 */
export function evalVisitorRoamProgress(
    kind: FlyingVisitorKind,
    rawP: number,
): number {
    const p = clamp(rawP, 0, 1);
    const easeInOutCubic = (t: number) =>
        t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    switch (kind) {
        case "sparrow":
            return 1 - (1 - p) * (1 - p);
        case "dragonfly":
            if (p < 0.44) return 0.5 * easeOutCubic(p / 0.44);
            if (p < 0.56) return 0.5;
            return 0.5 + 0.5 * easeInOutCubic((p - 0.56) / 0.44);
        case "butterfly":
            return 0.5 - 0.5 * Math.cos(p * Math.PI);
        case "damselfly":
            return easeInOutCubic(p);
    }
}

export function getVisitorReturnShowSec(
    scene?: BotanicalScene | null,
): number {
    const kind = scene?.visitorAnchor?.kind;
    if (kind === "dragonfly" || kind === "butterfly" || kind === "damselfly") {
        return 14.5;
    }
    return 16.5;
}

export function triggerBotanicalGust(
    runtime: BotanicalRuntimeState,
    timeSec: number,
    strength?: number,
    durationSec?: number,
): void {
    runtime.gustCount += 1;
    const g = runtime.gustCount;
    const sJitter = 0.5 + 0.5 * Math.sin(g * 2.399963);
    const dJitter = (g * 0.6180339) % 1;
    const iJitter = (g * 1.3247179) % 1;
    const resolvedStrength = strength ?? (0.58 + sJitter * 0.44);
    const resolvedDuration = durationSec ?? (3.8 + dJitter * 1.9);
    const quietSec = 11.0 + iJitter * 12.5;
    runtime.gustStartSec = timeSec;
    runtime.gustDurationSec = resolvedDuration;
    runtime.gustStrength = resolvedStrength;
    runtime.nextGustSec = timeSec + resolvedDuration + quietSec;
}

export function isBotanicalSceneActive(params: {
    runtime?: BotanicalRuntimeState;
    rawProgress: number;
    timeSec: number;
    scene: BotanicalScene | null;
    drifters: readonly Drifter[];
    reducedMotion: boolean;
    embedded: boolean;
}): boolean {
    const {
        runtime,
        rawProgress,
        timeSec,
        scene,
        drifters,
        reducedMotion,
        embedded,
    } = params;
    if (embedded || reducedMotion) return false;
    if (rawProgress < 1) return true;
    if (drifters.some((d) => !d.ambient)) return true;
    if (
        scene &&
        scene.ornaments.some((o) =>
            Math.abs(o.push) > 0.0025 || Math.abs(o.vel) > 0.0025
        )
    ) {
        return true;
    }
    if (
        scene &&
        scene.branches.some((b) =>
            Math.abs(b.tipPush ?? 0) > 0.0025 ||
            Math.abs(b.tipVel ?? 0) > 0.0025
        )
    ) {
        return true;
    }
    if (!runtime) return false;
    if (
        Math.abs(runtime.windPos) > 0.002 || Math.abs(runtime.windVel) > 0.002
    ) {
        return true;
    }
    if (
        inTimeWindow(timeSec, runtime.gustStartSec, runtime.gustDurationSec) ||
        (runtime.breezeImpulseStrength > 0 &&
            inTimeWindow(timeSec, runtime.breezeImpulseStartSec, 2.6)) ||
        (runtime.awakened &&
            inTimeWindow(timeSec, runtime.awakenStartSec, 1.9)) ||
        inTimeWindow(timeSec, runtime.haloPulseStartSec, 1.45) ||
        inTimeWindow(timeSec, runtime.fireflyBoostStartSec, 1.85) ||
        inTimeWindow(timeSec, runtime.plumSnowBurstStartSec, 2.2) ||
        inTimeWindow(timeSec, runtime.lastInteractionSec, 2.2)
    ) {
        return true;
    }
    if (
        runtime.visitorMode === "departing" ||
        runtime.visitorMode === "roaming"
    ) {
        return true;
    }
    if (runtime.visitorMode === "returning") {
        const showAt = getVisitorReturnShowSec(scene);
        if (timeSec - runtime.visitorStateStartSec >= showAt) {
            return true;
        }
    }
    if (runtime.dewState !== "hanging") return true;
    return false;
}

export function nextBotanicalWakeDelayMs(
    runtime: BotanicalRuntimeState | undefined,
    timeSec: number,
    scene?: BotanicalScene | null,
): number {
    if (!runtime) return 14_000;
    const candidates: number[] = [];
    if (runtime.nextGustSec > timeSec) {
        candidates.push((runtime.nextGustSec - timeSec) * 1000);
    }
    if (runtime.visitorMode === "returning") {
        const wakeAt = runtime.visitorStateStartSec +
            getVisitorReturnShowSec(scene);
        if (wakeAt > timeSec) {
            candidates.push((wakeAt - timeSec) * 1000);
        }
    }
    if (runtime.dewState === "hanging" && runtime.dewStateStartSec > -100) {
        const dewDropAt = runtime.dewStateStartSec + 13.6;
        if (dewDropAt > timeSec) {
            candidates.push((dewDropAt - timeSec) * 1000);
        }
    }
    if (candidates.length === 0) return 12_000;
    return Math.round(clamp(Math.min(...candidates), 250, 24_000));
}

export const BOTANICAL_ARCHETYPE_NAMES: Readonly<
    Record<ConcreteBotanicalSpecies, readonly [string, string, string]>
> = {
    plum: ["横斜疏影", "昂霄双干", "临水倒挂"],
    ginkgo: ["斜柯金扇", "高枝垂荫", "交枝掩映"],
    maple: ["斜柯丹枫", "高枝霜林", "双柯掩映"],
    eucalyptus: ["折枝清露", "修枝素影", "双枝交映"],
    fern: ["翠蕨舒卷", "双羽清荫", "临涧新卷"],
};

export function resolveBotanicalArchetype(
    species: ConcreteBotanicalSpecies,
    dateKey: string,
    override?: BotanicalArchetype,
): BotanicalArchetype {
    if (override === 0 || override === 1 || override === 2) return override;
    return (hashFnv1a(`${dateKey}:${species}:archetype`) %
        3) as BotanicalArchetype;
}

/**
 * Determines whether the scene should use the compact mobile composition.
 * Unifies the 768px layout breakpoint, covers short landscape viewports,
 * and ensures portrait embedded previews (e.g. 9:19.5 phone cards) render
 * the true mobile composition.
 */
export function isCompactBotanicalViewport(
    width: number,
    height: number,
    embedded = false,
): boolean {
    if (width <= 0 || height <= 0) return false;
    if (embedded) return height > width;
    return width < 768 || height < 540;
}

/**
 * Resolves the virtual coordinate space for botanical scene generation.
 * Embedded desktop previews render a full desktop-proportioned scene (1440px wide)
 * while portrait mobile previews render a mobile-proportioned scene (390px wide).
 */
export function resolveBotanicalViewport(
    width: number,
    height: number,
    embedded: boolean,
): BotanicalViewportMetrics {
    if (!embedded || width <= 0 || height <= 0) {
        return { sceneWidth: width, sceneHeight: height, renderScale: 1 };
    }
    const sceneWidth = height > width ? 390 : 1440;
    const sceneHeight = Math.max(1, Math.round(sceneWidth * (height / width)));
    return {
        sceneWidth,
        sceneHeight,
        renderScale: width / sceneWidth,
    };
}

export function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function clamp(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v));
}

export function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

export function easeOutCubic(t: number): number {
    return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
}

export function easeOutQuart(t: number): number {
    return 1 - Math.pow(1 - clamp(t, 0, 1), 4);
}

export function cubicPoint(
    p0: Point2D,
    p1: Point2D,
    p2: Point2D,
    p3: Point2D,
    t: number,
): Point2D {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    return {
        x: uu * u * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x +
            tt * t * p3.x,
        y: uu * u * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y +
            tt * t * p3.y,
    };
}

export function cubicTangent(
    p0: Point2D,
    p1: Point2D,
    p2: Point2D,
    p3: Point2D,
    t: number,
): number {
    const u = 1 - t;
    const dx = 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) +
        3 * t * t * (p3.x - p2.x);
    const dy = 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) +
        3 * t * t * (p3.y - p2.y);
    return Math.atan2(dy, dx);
}

export interface SampleBranchOpts {
    steps?: number;
    widthStart: number;
    widthEnd: number;
    t0: number;
    t1: number;
    flexSpan?: number;
    phase?: number;
    waveLag?: number;
    ghost?: boolean;
    midground?: boolean;
    brushStyle?: "standard" | "woody-gnarl" | "iron-plum";
    twistU?: number;
    snowCushions?: boolean;
    wobble?: number;
    parentRef?: BranchParentRef | null;
    isContinuation?: boolean;
    hasContinuation?: boolean;
    forkNodes?: readonly number[];
}

function evalEdgeTooth(
    u: number,
    phase: number,
    sideShift: number,
): number {
    const raw = Math.sin(u * Math.PI * 5.2 + phase + sideShift) * 0.48 +
        Math.sin(u * Math.PI * 11.7 + phase * 1.73 + sideShift * 1.9 + 1.1) *
            0.34 +
        Math.sin(u * Math.PI * 19.3 + phase * 2.91 + sideShift * 2.7 + 2.4) *
            0.18;
    return clamp(raw, -1, 1);
}

function evalForkWidthFactor(
    u: number,
    forkNodes: readonly number[] | undefined,
): number {
    if (!forkNodes || forkNodes.length === 0) return 1;
    let factor = 1;
    const stepPerFork = clamp(0.18 / Math.max(1, forkNodes.length), 0.06, 0.14);
    for (const nu of forkNodes) {
        // Subtle nodal swell right at the fork joint
        const dist = (u - nu) / 0.045;
        factor += 0.11 * Math.exp(-dist * dist);
        // Smooth stepped reduction after the fork (da Vinci pipe-model feel)
        const s = clamp((u - (nu - 0.025)) / 0.05, 0, 1);
        const smooth = s * s * (3 - 2 * s);
        factor -= stepPerFork * smooth;
    }
    return clamp(factor, 0.62, 1.24);
}

export function sampleBranch(
    p0: Point2D,
    p1: Point2D,
    p2: Point2D,
    p3: Point2D,
    opts: SampleBranchOpts,
    rng: () => number,
): BranchData {
    const steps = opts.steps ?? 36;
    const points: BranchSample[] = [];
    const wobble = opts.wobble ?? 0;
    const phaseW = rng() * 6.28;
    for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const pt = cubicPoint(p0, p1, p2, p3, u);
        const ang = cubicTangent(p0, p1, p2, p3, u);
        const env = Math.sin(u * Math.PI);
        const gnarlKick = opts.brushStyle === "iron-plum"
            ? Math.sin(u * Math.PI * 3.6 + phaseW * 0.7) * 1.45 * env
            : opts.brushStyle === "woody-gnarl"
            ? Math.sin(u * Math.PI * 3.2 + phaseW * 0.85) * 1.05 * env +
                Math.sin(u * Math.PI * 6.8 + phaseW * 1.6) * 0.32 * env
            : 0;
        const off = wobble
            ? Math.sin(u * Math.PI * 2.8 + phaseW) * wobble * env + gnarlKick
            : gnarlKick;
        const rx = pt.x - Math.sin(ang) * off;
        const ry = pt.y + Math.cos(ang) * off;
        points.push({
            x: rx,
            y: ry,
            lx: rx - p0.x,
            ly: ry - p0.y,
            angle: ang,
            u,
            localFlex: Math.pow(u, 1.55) * (opts.flexSpan ?? 1.0),
            wFactor: evalForkWidthFactor(u, opts.forkNodes),
            edgeL: evalEdgeTooth(u, phaseW, 0),
            edgeR: evalEdgeTooth(u, phaseW, 2.37),
        });
    }
    return {
        points,
        widthStart: opts.widthStart,
        widthEnd: opts.widthEnd,
        t0: opts.t0,
        t1: opts.t1,
        phase: opts.phase ?? 0,
        waveLag: opts.waveLag,
        ghost: Boolean(opts.ghost),
        midground: Boolean(opts.midground),
        brushStyle: opts.brushStyle ?? "standard",
        twistU: opts.twistU,
        snowCushions: opts.snowCushions,
        parentRef: opts.parentRef ?? null,
        isContinuation: Boolean(opts.isContinuation),
        hasContinuation: Boolean(opts.hasContinuation),
        frameId: -1,
        worldCache: null,
    };
}

export interface SampleWoodyBranchOpts extends SampleBranchOpts {
    readonly segCurve?: number;
}

/**
 * Generates an organic multi-internode woody branch through 3–5 waypoints.
 * Internodes are taut with gentle alternation; interior nodes preserve crisp
 * 14°–30° calligraphic bends with localized nodal swell and stepped taper.
 */
export function sampleWoodyBranch(
    nodes: readonly Point2D[],
    opts: SampleWoodyBranchOpts,
    rng: () => number,
): BranchData {
    if (nodes.length < 2) {
        const pt = nodes[0] ?? { x: 0, y: 0 };
        return sampleBranch(pt, pt, pt, pt, opts, rng);
    }
    if (nodes.length === 2) {
        const a = nodes[0];
        const b = nodes[1];
        return sampleBranch(
            a,
            lerpPoint(a, b, 0.35),
            lerpPoint(a, b, 0.70),
            b,
            opts,
            rng,
        );
    }

    const totalSteps = Math.max(nodes.length * 4, opts.steps ?? 42);
    const segCurve = opts.segCurve ?? 0.06;
    const phaseW = rng() * 6.28;

    const segLens: number[] = [];
    let totalLen = 0;
    for (let k = 0; k < nodes.length - 1; k++) {
        const len = Math.max(
            1,
            Math.hypot(nodes[k + 1].x - nodes[k].x, nodes[k + 1].y - nodes[k].y),
        );
        segLens.push(len);
        totalLen += len;
    }

    // Allocate integer steps per internode proportional to chord length
    const segSteps: number[] = [];
    let allocated = 0;
    for (let k = 0; k < segLens.length; k++) {
        const s = k === segLens.length - 1
            ? Math.max(3, totalSteps - allocated)
            : Math.max(3, Math.round((segLens[k] / totalLen) * totalSteps));
        segSteps.push(s);
        allocated += s;
    }

    const rawPts: Point2D[] = [];
    const interiorNodeIndices: number[] = [];
    for (let k = 0; k < nodes.length - 1; k++) {
        const a = nodes[k];
        const b = nodes[k + 1];
        const len = segLens[k];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const nx = -dy / len;
        const ny = dx / len;
        const sign = k % 2 === 0 ? 1 : -1;
        const arch = len * segCurve * sign;
        const cp1 = {
            x: lerp(a.x, b.x, 0.34) + nx * arch,
            y: lerp(a.y, b.y, 0.34) + ny * arch,
        };
        const cp2 = {
            x: lerp(a.x, b.x, 0.68) + nx * arch * 0.55,
            y: lerp(a.y, b.y, 0.68) + ny * arch * 0.55,
        };
        const stepsK = segSteps[k];
        const startI = k === 0 ? 0 : 1;
        if (k > 0) {
            interiorNodeIndices.push(rawPts.length - 1);
        }
        const internodeGnarl = opts.wobble ??
            (opts.brushStyle === "woody-gnarl" ? 0.95 : 0.48);
        for (let i = startI; i <= stepsK; i++) {
            const tSeg = i / stepsK;
            const pt = cubicPoint(a, cp1, cp2, b, tSeg);
            if (internodeGnarl > 0) {
                const segEnv = Math.sin(tSeg * Math.PI);
                const tremor = (Math.sin(
                    tSeg * Math.PI * 2.4 + phaseW + k * 1.7,
                ) * 0.68 +
                    Math.sin(tSeg * Math.PI * 5.2 + phaseW * 1.9 + k * 2.3) *
                        0.32) * internodeGnarl * segEnv;
                rawPts.push({
                    x: pt.x + nx * tremor,
                    y: pt.y + ny * tremor,
                });
            } else {
                rawPts.push(pt);
            }
        }
    }

    // 3-sample muscular wood bend at interior nodes: preserves calligraphic elbow
    // character while eliminating harsh 1px bent-wire kinks
    const snap = rawPts.map((p) => ({ x: p.x, y: p.y }));
    for (const idx of interiorNodeIndices) {
        if (idx >= 2 && idx <= rawPts.length - 3) {
            const prev = snap[idx - 1];
            const curr = snap[idx];
            const next = snap[idx + 1];
            rawPts[idx - 1] = {
                x: prev.x * 0.85 + curr.x * 0.15,
                y: prev.y * 0.85 + curr.y * 0.15,
            };
            rawPts[idx] = {
                x: prev.x * 0.26 + curr.x * 0.48 + next.x * 0.26,
                y: prev.y * 0.26 + curr.y * 0.48 + next.y * 0.26,
            };
            rawPts[idx + 1] = {
                x: next.x * 0.85 + curr.x * 0.15,
                y: next.y * 0.85 + curr.y * 0.15,
            };
        } else if (idx > 0 && idx < rawPts.length - 1) {
            const prev = snap[idx - 1];
            const curr = snap[idx];
            const next = snap[idx + 1];
            rawPts[idx] = {
                x: prev.x * 0.24 + curr.x * 0.52 + next.x * 0.24,
                y: prev.y * 0.24 + curr.y * 0.52 + next.y * 0.24,
            };
        }
    }

    const n = rawPts.length;
    const denom = Math.max(1, n - 1);
    const nodeUs = interiorNodeIndices.map((idx) => idx / denom);
    const mergedForks = opts.forkNodes
        ? [...nodeUs, ...opts.forkNodes]
        : nodeUs;
    const p0 = rawPts[0];
    const points: BranchSample[] = [];
    for (let i = 0; i < n; i++) {
        const u = i / denom;
        const prev = rawPts[Math.max(0, i - 1)];
        const next = rawPts[Math.min(n - 1, i + 1)];
        const ang = Math.atan2(next.y - prev.y, next.x - prev.x);
        const pt = rawPts[i];
        points.push({
            x: pt.x,
            y: pt.y,
            lx: pt.x - p0.x,
            ly: pt.y - p0.y,
            angle: ang,
            u,
            localFlex: Math.pow(u, 1.55) * (opts.flexSpan ?? 1.0),
            wFactor: evalForkWidthFactor(u, mergedForks),
            edgeL: evalEdgeTooth(u, phaseW, 0),
            edgeR: evalEdgeTooth(u, phaseW, 2.37),
        });
    }

    return {
        points,
        widthStart: opts.widthStart,
        widthEnd: opts.widthEnd,
        t0: opts.t0,
        t1: opts.t1,
        phase: opts.phase ?? 0,
        waveLag: opts.waveLag,
        ghost: Boolean(opts.ghost),
        midground: Boolean(opts.midground),
        brushStyle: opts.brushStyle ?? "standard",
        twistU: opts.twistU,
        snowCushions: opts.snowCushions,
        parentRef: opts.parentRef ?? null,
        isContinuation: Boolean(opts.isContinuation),
        hasContinuation: Boolean(opts.hasContinuation),
        frameId: -1,
        worldCache: null,
    };
}

export function mirrorSceneGeometryToLeft(
    scene: BotanicalScene,
    width: number,
): void {
    scene.side = "left";
    for (const b of scene.branches) {
        for (const pt of b.points) {
            pt.x = width - pt.x;
            pt.lx = -pt.lx;
            const rawA = Math.PI - pt.angle;
            pt.angle = Math.atan2(Math.sin(rawA), Math.cos(rawA));
        }
        b.frameId = -1;
        b.worldCache = null;
    }
    for (const r of scene.rocks) {
        for (const pt of r.points) {
            pt.x = width - pt.x;
        }
        for (const m of r.mossDots) {
            m.x = width - m.x;
            m.rot = -m.rot;
        }
    }
    for (const o of scene.ornaments) {
        o.angleOffset = -o.angleOffset;
        if (o.kind === "fernPinna") {
            o.side = o.side === 1 ? -1 : 1;
            o.curve = -o.curve;
            o.whip = -o.whip;
        } else if (o.kind === "fernCrozier") {
            o.side = o.side === 1 ? -1 : 1;
        } else if (
            o.kind === "plumBlossom" || o.kind === "plumBud" ||
            o.kind === "mapleLeaf"
        ) {
            o.rotation = -o.rotation;
        }
    }
    if (scene.visitorAnchor) {
        for (const ff of scene.visitorAnchor.fireflies) {
            (ff as { x: number }).x = width - ff.x;
        }
        if (scene.visitorAnchor.kind === "butterfly") {
            (scene.visitorAnchor as { angleOffset: number }).angleOffset =
                -scene.visitorAnchor.angleOffset;
            if (scene.visitorAnchor.perches) {
                for (const slot of scene.visitorAnchor.perches) {
                    if (slot.angleOffset !== undefined) {
                        (slot as { angleOffset: number }).angleOffset =
                            -slot.angleOffset;
                    }
                }
            }
        } else if (scene.visitorAnchor.kind === "dew-or-firefly") {
            (scene.visitorAnchor as { tipOffsetX: number }).tipOffsetX = -scene
                .visitorAnchor.tipOffsetX;
        } else if (
            scene.visitorAnchor.kind === "damselfly" && scene.visitorAnchor.dew
        ) {
            (scene.visitorAnchor.dew as { tipOffsetX: number }).tipOffsetX =
                -scene.visitorAnchor.dew.tipOffsetX;
        }
    }
    if (scene.bounds) {
        scene.bounds = {
            minX: width - scene.bounds.maxX,
            minY: scene.bounds.minY,
            maxX: width - scene.bounds.minX,
            maxY: scene.bounds.maxY,
        };
    }
}

export function applyWorkspaceClearance(
    branches: BranchData[],
    w: number,
    h: number,
    scale: number,
): void {
    const searchCx = w * 0.50;
    const searchCy = h * 0.405;
    const searchRx = Math.max(356 * scale, Math.min(370, w * 0.255));
    const searchRy = 106 * scale;

    const plateCx = w * 0.50;
    const plateCy = h * 0.56;
    const plateRx = Math.min(340 * scale, w * 0.24);
    const plateRy = 128 * scale;

    const pushPointOut = (pt: BranchSample) => {
        const dxA = (pt.x - searchCx) / searchRx;
        const dyA = (pt.y - searchCy) / searchRy;
        const d2A = dxA * dxA + dyA * dyA;
        if (d2A < 1.0) {
            if (d2A > 1e-4) {
                const invA = 1 / Math.hypot(dxA, dyA);
                pt.x = searchCx + dxA * invA * searchRx +
                    dxA * invA * 18 * scale * (1 - d2A);
                pt.y = searchCy + dyA * invA * searchRy +
                    dyA * invA * 10 * scale * (1 - d2A);
            } else {
                pt.x = searchCx + searchRx + 18 * scale;
            }
        }
        const dxB = (pt.x - plateCx) / plateRx;
        const dyB = (pt.y - plateCy) / plateRy;
        const d2B = dxB * dxB + dyB * dyB;
        if (d2B < 1.0 && d2B > 1e-4) {
            const pushB = (1 - d2B) * 26 * scale;
            const invB = 1 / Math.hypot(dxB, dyB);
            pt.x += dxB * invB * pushB;
            pt.y += dyB * invB * pushB * 0.4;
        }
    };

    const refreshBranchMetrics = (b: BranchData) => {
        if (b.points.length < 2) return;
        const p0 = b.points[0];
        for (let i = 0; i < b.points.length; i++) {
            b.points[i].lx = b.points[i].x - p0.x;
            b.points[i].ly = b.points[i].y - p0.y;
            const prev = b.points[Math.max(0, i - 1)];
            const next = b.points[Math.min(b.points.length - 1, i + 1)];
            b.points[i].angle = Math.atan2(next.y - prev.y, next.x - prev.x);
        }
    };

    for (const b of branches) {
        if (b.parentRef || b.ghost) continue;
        for (const pt of b.points) {
            pushPointOut(pt);
        }
        refreshBranchMetrics(b);
    }

    for (const b of branches) {
        if (!b.parentRef || b.ghost) continue;
        const anchor = b.parentRef.branch.points[b.parentRef.idx];
        if (anchor && b.points.length > 0) {
            const dx = anchor.x - b.points[0].x;
            const dy = anchor.y - b.points[0].y;
            if (Math.abs(dx) > 1e-3 || Math.abs(dy) > 1e-3) {
                for (const pt of b.points) {
                    pt.x += dx;
                    pt.y += dy;
                }
            }
        }
        for (let i = 1; i < b.points.length; i++) {
            pushPointOut(b.points[i]);
        }
        refreshBranchMetrics(b);
    }
}

export function computeBranchWorldPoints(
    branch: BranchData,
    timeSec: number,
    reducedMotion: boolean,
    windCalm: number,
    scale: number,
    frameSeq: number,
    breezeImpulse = 0,
    runtime?: BotanicalRuntimeState,
): WorldSample[] {
    if (branch.frameId === frameSeq && branch.worldCache) {
        return branch.worldCache;
    }

    let baseDAngle = 0;
    let anchorX = branch.points[0].x;
    let anchorY = branch.points[0].y;

    if (branch.parentRef) {
        const pWorld = computeBranchWorldPoints(
            branch.parentRef.branch,
            timeSec,
            reducedMotion,
            windCalm,
            scale,
            frameSeq,
            breezeImpulse,
            runtime,
        );
        const pPt = pWorld[branch.parentRef.idx];
        baseDAngle = pPt.dAngle;
        anchorX = pPt.x;
        anchorY = pPt.y;
    }

    const cosA = Math.cos(baseDAngle);
    const sinA = Math.sin(baseDAngle);
    const waveLag = branch.waveLag ?? 0;

    const gustEnv = evalGustEnvelope(runtime, timeSec, windCalm, reducedMotion);
    const gustAge = gustEnv > 0 && runtime ? timeSec - runtime.gustStartSec : 0;
    const branchPush = reducedMotion ? 0 : (branch.tipPush ?? 0);
    const springParams = resolveBranchSpringParams(branch, scale);

    let out = branch.worldCache;
    if (!out || out.length !== branch.points.length) {
        out = new Array(branch.points.length);
        for (let i = 0; i < branch.points.length; i++) {
            out[i] = { x: 0, y: 0, angle: 0, dAngle: 0 };
        }
        branch.worldCache = out;
    }

    for (let i = 0; i < branch.points.length; i++) {
        const pt = branch.points[i];
        const rx = anchorX + pt.lx * cosA - pt.ly * sinA;
        const ry = anchorY + pt.lx * sinA + pt.ly * cosA;
        let breeze = 0;
        if (!reducedMotion) {
            if (runtime) {
                const ambPhase = runtime.ambientSimSec * 0.72 + branch.phase -
                    pt.u * (waveLag * 0.5 + 0.35);
                const rawAmb = Math.sin(ambPhase) * 0.62 +
                    Math.sin(ambPhase * 0.61 + 1.4) * 0.38;
                const ambientWave = rawAmb * 0.35 *
                    springParams.ambientWeight * windCalm *
                    (1 - clamp(gustEnv, 0, 1) * 0.55);
                const wavePhase = gustAge * 2.5 - rx * 0.0022 - pt.u * waveLag +
                    branch.phase;
                const gustWave = gustEnv > 0
                    ? (Math.sin(wavePhase) * 0.65 +
                        Math.sin(wavePhase * 1.68 + 0.9) * 0.35) * gustEnv
                    : 0;
                breeze = ambientWave + gustWave + breezeImpulse + branchPush;
            } else {
                breeze =
                    (Math.sin(timeSec * 0.66 + branch.phase - pt.u * waveLag) *
                                0.65 +
                            Math.sin(
                                    timeSec * 1.40 +
                                        (branch.phase - pt.u * waveLag) * 1.7 +
                                        1.1,
                                ) *
                                0.35) *
                        windCalm +
                    breezeImpulse +
                    branchPush;
            }
        }
        const worldAng = pt.angle + baseDAngle;
        const nx = -Math.sin(worldAng);
        const ny = Math.cos(worldAng);
        const tx = Math.cos(worldAng);
        const ty = Math.sin(worldAng);
        const amp = 7.5 * scale * pt.localFlex;
        const bend = breeze * amp;
        const arcRetract = Math.min(amp * 0.28, breeze * breeze * amp * 0.16);
        const ldx = (nx * 0.65 + 0.35) * bend - tx * arcRetract;
        const ldy = (ny * 0.65) * bend - ty * arcRetract;
        const ldAngle = breeze * 0.032 * pt.localFlex;
        const slot = out[i];
        slot.x = rx + ldx;
        slot.y = ry + ldy;
        slot.angle = worldAng + ldAngle;
        slot.dAngle = baseDAngle + ldAngle;
    }

    branch.frameId = frameSeq;
    return out;
}
