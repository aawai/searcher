import { useEffect, useRef, useState } from "react";
import type { IllustrationName } from "./types.ts";

interface RetroPixelSvgProps {
    name: IllustrationName;
    className?: string;
    size?: "sm" | "md" | "lg";
}

type CanonicalIllustration = Exclude<IllustrationName, "auth-or-error">;

function resolveCanonicalName(name: IllustrationName): CanonicalIllustration {
    return name === "auth-or-error" ? "load-error" : name;
}

function prefersReducedMotion(): boolean {
    return typeof globalThis !== "undefined" &&
        typeof globalThis.matchMedia === "function" &&
        globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 2-3 tone precision dot-matrix palette (resolved via CSS tokens):
 * ink (`k`) + paper/mid/shade neutral steps (`w`/`m`/`s`) + single signal dot (`a` -> `--accent`).
 */
const PALETTE: Readonly<Record<string, string>> = {
    k: "var(--px-ink)",
    w: "var(--px-paper)",
    m: "var(--px-mid)",
    s: "var(--px-shade)",
    a: "var(--px-signal)",
    x: "var(--px-shadow)",
};

interface RunRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly ch: string;
}

function mergeRows(rows: readonly string[]): RunRect[] {
    const rects: RunRect[] = [];
    for (let y = 0; y < rows.length; y++) {
        const row = rows[y];
        let x = 0;
        while (x < row.length) {
            const ch = row[x];
            if (ch === "." || ch === " " || !PALETTE[ch]) {
                x++;
                continue;
            }
            let end = x + 1;
            while (end < row.length && row[end] === ch) end++;
            rects.push({ x, y, w: end - x, ch });
            x = end;
        }
    }
    return rects;
}

function PixelLayer({
    rows,
    ox = 0,
    oy = 0,
    className,
}: {
    rows: readonly string[];
    ox?: number;
    oy?: number;
    className?: string;
}) {
    const rects = mergeRows(rows);
    return (
        <g className={className}>
            {rects.map((r, i) => (
                <rect
                    key={i}
                    x={ox + r.x}
                    y={oy + r.y}
                    width={r.w}
                    height={1}
                    fill={PALETTE[r.ch]}
                />
            ))}
        </g>
    );
}

/**
 * 8 minimal precision dot-matrix empty-state glyphs on a 40×30 integer grid.
 * Rendered lazily via `React.lazy` in `Illustration.tsx` so initial static JS
 * stays untouched across all non-retro styles.
 */
interface SpriteSpec {
    readonly base: readonly string[];
    readonly fx: readonly string[];
    readonly fxClass: string;
    readonly ox?: number;
    readonly oy?: number;
}

const SPRITES: Readonly<Record<CanonicalIllustration, SpriteSpec>> = {
    // 1. Minimal folded document sheet + floating signal-dot cursor
    "empty-documents": {
        base: [
            "........................................",
            "...........kkkkkkkkkkkkkkk..............",
            "...........kwwwwwwwwwwwwwkk.............",
            "...........kwwwwwwwwwwwwmwk.............",
            "...........kwwwwwwwwwwwkmmkk............",
            "...........kwwwwwwwwwwwkkkkk............",
            "...........kwwwwwwwwwwwwwwwk............",
            "...........kwwkkkkkkkkkwwwwk............",
            "...........kwwwwwwwwwwwwwwwk............",
            "...........kwwkskskskskwwwwk............",
            "...........kwwwwwwwwwwwwwwwk............",
            "...........kwwkkkkkkkkwwwwwk............",
            "...........kwwwwwwwwwwwwwwwk............",
            "...........kwwkskskskwwwwwwk............",
            "...........kwwwwwwwwwwwwwwwk............",
            "...........kwwkskskwwwwwwwwk............",
            "...........kwwwwwwwwwwwwwwwk............",
            "...........kmmmmmmmmmmmmmmmk............",
            "...........kkkkkkkkkkkkkkkkk............",
            "........................................",
            ".............x.x.x.x.x.x.x.x............",
        ],
        fx: [
            "..............................kk........",
            ".............................kaak.......",
            ".............................kaak.......",
            "..............................kk........",
            "........................................",
            ".............................s..s.......",
            "........................................",
            "...........................s..s..s......",
        ],
        fxClass: "ill-px-bob",
        oy: 4,
    },
    // 2. Crisp 2×2 module tray + one lifting active module with signal LED
    "empty-apps": {
        base: [
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            ".......kkkkkkkkk....kkkkkkkkk...........",
            ".......kwwwwwwwk....ksssssssk...........",
            ".......kwmwmwmwk....ks.s.s.sk...........",
            ".......kwwwwwwwk....ksssssssk...........",
            ".......kwmwmwmwk....ks.s.s.sk...........",
            ".......kwwwwwwwk....ksssssssk...........",
            ".......kmmmmmmmk....ks.s.s.sk...........",
            ".......kkkkkkkkk....kkkkkkkkk...........",
            "........................................",
            ".......kkkkkkkkk....kkkkkkkkk...........",
            ".......kwwwwwwwk....kwwwwwwwk...........",
            ".......kwmwmwmwk....kwmwmwmwk...........",
            ".......kwwwwwwwk....kwwwwwwwk...........",
            ".......kmmmmmmmk....kmmmmmmmk...........",
            ".......kkkkkkkkk....kkkkkkkkk...........",
            "........................................",
            "........x.x.x.x.x.x.x.x.x.x.x...........",
        ],
        fx: [
            ".......................kkkkkkkkk........",
            ".......................kwwwwwwwk........",
            ".......................kwwwwwaak........",
            ".......................kwwwwwaak........",
            ".......................kwwwwwwwk........",
            ".......................kmmmmmmmk........",
            ".......................kkkkkkkkk........",
        ],
        fxClass: "ill-px-lift",
        oy: 3,
    },
    // 3. Minimal dot-matrix dialogue frame + 3 pulsing signal squares
    "empty-ask": {
        base: [
            "........................................",
            "........................................",
            "......kkkkkkkkkkkkkkkkkkkkkkkkkkkk......",
            "......kwwwwwwwwwwwwwwwwwwwwwwwwwwk......",
            "......kw.m.m.m.m.m.m.m.m.m.m.m.mwk......",
            "......kwwwwwwwwwwwwwwwwwwwwwwwwwwk......",
            "......kwwwwwwwwwwwwwwwwwwwwwwwwwwk......",
            "......kwwwwwwwwwwwwwwwwwwwwwwwwwwk......",
            "......kwwwwwwwwwwwwwwwwwwwwwwwwwwk......",
            "......kwwwwwwwwwwwwwwwwwwwwwwwwwwk......",
            "......kwwwwwwwwwwwwwwwwwwwwwwwwwwk......",
            "......kw.m.m.m.m.m.m.m.m.m.m.m.mwk......",
            "......kmmmmmmmmmmmmmmmmmmmmmmmmmmk......",
            "......kkkkkkkkk..kkkkkkkkkkkkkkkkk......",
            "..............k..k......................",
            "..............k.k.......................",
            "..............kk........................",
            "........................................",
            "........x.x.x.x.x.x.x.x.x.x.x.x.........",
        ],
        fx: [
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "..............aa..aa..aa................",
            "..............aa..aa..aa................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
        ],
        fxClass: "ill-px-twinkle",
        oy: 5,
    },
    // 4. Clean geometric dot-matrix bin + faint calibration pixels
    "empty-trash": {
        base: [
            "........................................",
            "........................................",
            "................kkkkkkkk................",
            "................kwwwwwwk................",
            "..........kkkkkkkkkkkkkkkkkkkk..........",
            "..........kmmmmmmmmmmmmmmmmmmk..........",
            "..........kkkkkkkkkkkkkkkkkkkk..........",
            "............kwwwwwwwwwwwwwwk............",
            "............kw.skw.skw.skwwk............",
            "............kw.skw.skw.skwwk............",
            "............kw.skw.skw.skwwk............",
            "............kw.skw.skw.skwwk............",
            "............kw.skw.skw.skwwk............",
            "............kw.skw.skw.skwwk............",
            "............kw.skw.skw.skwwk............",
            "............kmmmmmmmmmmmmmmk............",
            "............kkkkkkkkkkkkkkkk............",
            "........................................",
            ".............x.x.x.x.x.x.x.x............",
        ],
        fx: [
            ".......a.........................s......",
            "......aaa.......................s.s.....",
            ".......a.........................s......",
            "........................................",
            "..................................a.....",
            "........................................",
            "......s.................................",
        ],
        fxClass: "ill-px-twinkle",
        oy: 5,
    },
    // 5. Square instrument reticle / loupe + signal center pixel
    "no-results": {
        base: [
            "........................................",
            "........................................",
            "........kkkkkkkkkkkkkk..................",
            "........kwwwwwwwwwwwwk..................",
            "........kwm.m.m.m.m.wk..................",
            "........kwwwwwwwwwwwwk..................",
            "........kwm.wwwwwwm.wk..................",
            "........kwwwwwwwwwwwwk..................",
            "........kwm.wwwwwwm.wk..................",
            "........kwwwwwwwwwwwwk..................",
            "........kwm.wwwwwwm.wk..................",
            "........kwwwwwwwwwwwwk..................",
            "........kwm.m.m.m.m.wk..................",
            "........kmmmmmmmmmmmmk..................",
            "........kkkkkkkkkkkkkk..................",
            "....................kk..................",
            ".....................kk.................",
            "......................kk................",
            ".......................kk...............",
            "........................kk..............",
            ".........................kk.............",
            "..........x.x.x.x.x.x.x.................",
        ],
        fx: [
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "..............s..s......................",
            "........................................",
            "..............a..a......................",
            "..............a..a......................",
            "........................................",
            "..............s..s......................",
        ],
        fxClass: "ill-px-bob",
        oy: 4,
    },
    // 6. Precision square compass dial + stepped signal needle
    "not-found": {
        base: [
            "........................................",
            "................kkkkkkkk................",
            "................kwwwwwwk................",
            "..........kkkkkkkkkkkkkkkkkkkk..........",
            "..........kwwwwwwwwkkwwwwwwwwk..........",
            "..........kwwwwwwwwwwwwwwwwwwk..........",
            "..........kwm.m.m.m.m.m.m.m.wk..........",
            "..........kwwwwwwwwwwwwwwwwwwk..........",
            "..........kwwwwwwwwwwwwwwwwwwk..........",
            "..........kwwkwwwwwwwwwwwwkwwk..........",
            "..........kwwwwwwwwwwwwwwwwwwk..........",
            "..........kwwwwwwwwwwwwwwwwwwk..........",
            "..........kwm.m.m.m.m.m.m.m.wk..........",
            "..........kwwwwwwwwwwwwwwwwwwk..........",
            "..........kwwwwwwwwkkwwwwwwwwk..........",
            "..........kmmmmmmmmmmmmmmmmmmk..........",
            "..........kkkkkkkkkkkkkkkkkkkk..........",
            "........................................",
            "............x.x.x.x.x.x.x.x.x...........",
        ],
        fx: [
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "......................aa................",
            ".....................aaa................",
            "....................aa..................",
            "...................kk...................",
            "..................ss....................",
            ".................ss.....................",
        ],
        fxClass: "ill-px-tilt",
        oy: 5,
    },
    // 7. Minimal monochrome padlock + signal LED keyhole & stepped key
    "auth-required": {
        base: [
            "........................................",
            "............kkkkkkkkkk..................",
            "...........kwwwwwwwwwwk.................",
            "...........kwksssssskwk.................",
            "...........kwk......kwk.................",
            "...........kwk......kwk.................",
            "...........kwk......kwk.................",
            "........kkkkkkkkkkkkkkkkkk..............",
            "........kwwwwwwwwwwwwwwwwk..............",
            "........kwm.m.m.m.m.m.m.wk..............",
            "........kwwwwwwwaawwwwwwwk..............",
            "........kwwwwwwwaawwwwwwwk..............",
            "........kwwwwwwwkkwwwwwwwk..............",
            "........kwwwwwwwkkwwwwwwwk..............",
            "........kwwwwwwwwwwwwwwwwk..............",
            "........kmmmmmmmmmmmmmmmmk..............",
            "........kkkkkkkkkkkkkkkkkk..............",
            "........................................",
            "..........x.x.x.x.x.x.x.x...............",
        ],
        fx: [
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "..............................kkkk......",
            ".............................kwwwwk.....",
            ".............................kwakwk.....",
            ".............................kwwwwk.....",
            "..............................kkkk......",
            "...............................kk.......",
            "...............................kkk......",
            "...............................kk.......",
            "...............................kkk......",
        ],
        fxClass: "ill-px-tilt",
        oy: 5,
    },
    // 8. Diagnostic alert frame + signal ! badge & calibration sparks
    "load-error": {
        base: [
            "........................................",
            "........kkkkkkkkkkkkkkkkkkkkkkkk........",
            "........kwwwwwwwwwwwwwwwwwwwwwwk........",
            "........kwwm.m.m.m.m.m.m.m.m.wwk........",
            "........kwwwwwwwwwaaaawwwwwwwwwk........",
            "........kwwwwwwwwwaaaawwwwwwwwwk........",
            "........kwwwwwwwwwaaaawwwwwwwwwk........",
            "........kwwwwwwwwwaaaawwwwwwwwwk........",
            "........kwwwwwwwwwaaaawwwwwwwwwk........",
            "........kwwwwwwwwwwwwwwwwwwwwwwk........",
            "........kwwwwwwwwwaaaawwwwwwwwwk........",
            "........kwwwwwwwwwaaaawwwwwwwwwk........",
            "........kwwm.m.m.m.m.m.m.m.m.wwk........",
            "........kmmmmmmmmmmmmmmmmmmmmmmk........",
            "........kkkkkkkkkkkkkkkkkkkkkkkk........",
            "...........k..k..k..k..k..k..k..........",
            "........................................",
            "..........x.x.x.x.x.x.x.x.x.x...........",
        ],
        fx: [
            "....a...................................",
            "...aaa..................................",
            "....a...............................a...",
            "...................................aaa..",
            "....................................a...",
            "........................................",
            "...s................................s...",
        ],
        fxClass: "ill-px-twinkle",
        oy: 5,
    },
};

export function RetroPixelIllustration({
    name,
    className,
    size = "md",
}: RetroPixelSvgProps) {
    const canonical = resolveCanonicalName(name);
    const spec = SPRITES[canonical];
    const [pulseActive, setPulseActive] = useState(false);
    const timerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(
        null,
    );
    const rafRef = useRef<number | null>(null);

    useEffect(() => {
        return () => {
            if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
            if (timerRef.current !== null) clearTimeout(timerRef.current);
        };
    }, []);

    const triggerPulse = () => {
        if (prefersReducedMotion()) return;
        if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        setPulseActive(false);
        rafRef.current = requestAnimationFrame(() => {
            rafRef.current = null;
            setPulseActive(true);
            timerRef.current = globalThis.setTimeout(
                () => {
                    timerRef.current = null;
                    setPulseActive(false);
                },
                640,
            );
        });
    };

    return (
        <svg
            viewBox="0 0 40 30"
            fill="none"
            shapeRendering="crispEdges"
            xmlns="http://www.w3.org/2000/svg"
            className={className}
            data-size={size}
            data-illustration={name}
            data-illustration-style="retro-pixel"
            data-interactive="click"
            data-pulse={pulseActive ? "active" : undefined}
            aria-hidden
            focusable={false}
            onClick={triggerPulse}
        >
            <PixelLayer rows={spec.base} ox={spec.ox} oy={spec.oy} />
            <PixelLayer
                rows={spec.fx}
                ox={spec.ox}
                oy={spec.oy}
                className={spec.fxClass}
            />
        </svg>
    );
}
