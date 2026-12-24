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

/** Palette keys for GBA 16-bit item/prop pixel sprites (resolved via CSS tokens). */
const PALETTE: Readonly<Record<string, string>> = {
    k: "var(--px-ink)",
    w: "var(--px-paper)",
    m: "var(--px-paper-mid)",
    s: "var(--px-paper-sh)",
    b: "var(--px-sky)",
    d: "var(--px-sky-deep)",
    g: "var(--px-gold)",
    y: "var(--px-gold-sh)",
    o: "var(--px-wood)",
    u: "var(--px-wood-sh)",
    r: "var(--px-red)",
    a: "var(--px-mint)",
    p: "var(--px-sparkle)",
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
 * 8 bespoke GBA 16-bit item/prop pixel sprites on a 40×30 integer grid.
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
    // 1. Cream spiral notebook + floating sky/emerald quill pen
    "empty-documents": {
        base: [
            "........................................",
            "........................................",
            "........kkkkkkkkkkkkkk..................",
            ".......kbbbbbbbbbbbbbbk.................",
            "......kbbwwwwwwwwwwwwbbk................",
            "......kbdwwkwwkwwkwwkdbk................",
            "......kbbwwwwwwwwwwwwbbk................",
            "......kbbwmmmmmmmmmmwbbk................",
            "......kbbwwwwwwwwwwwwbbk................",
            "......kbbwkkkkkkkkkkwbbk................",
            "......kbbwwwwwwwwwwwwbbk................",
            "......kbbwmmmmmmmmmmwbbk................",
            "......kbbwwwwwwwwwwwwbbk................",
            "......kbbwkkkkkkwmmmwbbk................",
            "......kbbwwwwwwwwwwwwbbk................",
            "......kbbwmmmmmmwmmmwbbk................",
            "......kbbwwwwwwwwwwwwbbk................",
            "......kbbwkkkkkkwwwwmbbk................",
            "......kbbwwwwwwwwwwkmmbk................",
            "......kbbmmmmmmmmmkmmssk................",
            "......kbbssssssssksssssk................",
            "......kddddddddddkdddddk................",
            ".......kkkkkkkkkkkkkkkk.................",
            "........................................",
            "......xxxxxxxxxxxxxxxxxx................",
            ".......xxxxxxxxxxxxxxxx.................",
        ],
        fx: [
            "............................kk..........",
            "...........................kaak.........",
            "..........................kawwak........",
            ".........................kaawbbak.......",
            "........................kaawbbdk........",
            ".......................kawbbdkk.........",
            "......................kawbbdk...........",
            ".....................kwbbdkk............",
            "....................kggddk..............",
            "...................kgyyk................",
            "..................kgyk..................",
            ".................kkk....................",
        ],
        fxClass: "ill-px-bob",
        oy: 2,
    },
    // 2. Game cartridge popping out of a clean 2×2 handheld tray
    "empty-apps": {
        base: [
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "......kkkkkkkkkkkkkkkkkkkkkkkkkkkk......",
            ".....kwwwwwwwwwwwwwwwwwwwwwwwwwwwwk.....",
            ".....kwmmmmmmmmmmmmmmmmmmmmmmmmmmwk.....",
            ".....kwmmkbbbbbbbbkmmkbbbbbbbbkmmwk.....",
            ".....kwmmkbwwwwwwbkmmkbwwwwwwbkmmwk.....",
            ".....kwmmkbwmmmmwbkmmkbwmmmmwbkmmwk.....",
            ".....kwmmkbwwwwwwbkmmkbwwwwwwbkmmwk.....",
            ".....kwmmkddddddddkmmkddddddddkmmwk.....",
            ".....kwmmkkkkkkkkkkmmkkkkkkkkkkmmwk.....",
            ".....kwmssssssssssssssssssssssssswk.....",
            ".....kddddddddddddddddddddddddddddk.....",
            "......kkkkkkkkkkkkkkkkkkkkkkkkkkkk......",
            "........................................",
            ".....xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.....",
            "......xxxxxxxxxxxxxxxxxxxxxxxxxxxx......",
        ],
        fx: [
            ".............kkkkkkkkkkkkkk.............",
            "............kbbbbbbbbbbbbbbk............",
            "............kbwwwwwwwwwwwwbk............",
            "............kbwggaawwaaggwbk............",
            "............kbwggggggggggwbk............",
            "............kbwwwwwwwwwwwwbk............",
            "............kddddddddddddddk............",
            "..............kggyyggyyggk..............",
            "........................................",
            "........................................",
            "....p..............................p....",
            "...ppp............................ppp...",
            "....p..............................p....",
        ],
        fxClass: "ill-px-lift",
        oy: 2,
    },
    // 3. Double-framed crystal speech bubble + shining diamond star
    "empty-ask": {
        base: [
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            ".......kkkkkkkkkkkkkkkkkkkkkkkkk........",
            "......kwwwwwwwwwwwwwwwwwwwwwwwwwk.......",
            ".....kwkbbbbbbbbbbbbbbbbbbbbbbbkwk......",
            ".....kwkbwwwwwwwwwwwwwwwwwwwwwbkwk......",
            ".....kwkbwmmmmmmmmmmmmmmmmmmmwbkwk......",
            ".....kwkbwwwwwwwwwwwwwwwwwwwwwbkwk......",
            ".....kwkbwwwkkwwwkkkwwwkkwwwwwbkwk......",
            ".....kwkbwwkbbkwwkbbkwkbbkwwwwbkwk......",
            ".....kwkbwwkddkwwkddkwkddkwwwwbkwk......",
            ".....kwkbwwwkkwwwwkkwwwkkwwwwwbkwk......",
            ".....kwkbwwwwwwwwwwwwwwwwwwwwwbkwk......",
            ".....kwkbwssssssssssssssssssswbkwk......",
            ".....kwkdddddddddddddddddddddddkwk......",
            "......kwwwwwwwwk..kwwwwwwwwwwwwwk.......",
            ".......kkkkkkkk...kddddddddkkkkk........",
            "...............k..k.....................",
            "................kk......................",
            "........................................",
            "........................................",
            "........xxxxxxxxxxxxxxxxxxxxxxx.........",
            "..........xxxxxxxxxxxxxxxxxxx...........",
        ],
        fx: [
            "...............................p........",
            "..............................pap.......",
            ".............................pawwap.....",
            "............................paaggwap....",
            ".............................pawwap.....",
            "..............................pap.......",
            "...............................p........",
            "....p...................................",
            "...pgp..................................",
            "....p...................................",
        ],
        fxClass: "ill-px-twinkle",
        oy: 2,
    },
    // 4. Cozy tidy GBA treasure chest gleaming clean
    "empty-trash": {
        base: [
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "...........kkkkkkkkkkkkkkkkkk...........",
            "..........koooooooooooooooooouk.........",
            ".........koggyoooooooooooooyggok........",
            ".........koyyoowwwwwwwwwwooyyyok........",
            ".........koyyooooooooooooooyyyok........",
            ".........kgggggggggggggggggggggk........",
            ".........kuuuuuuuuuggguuuuuuuuuk........",
            ".........koooooookgwwwgkoooooook........",
            ".........koooooookgkykgkoooooook........",
            ".........koooooookgkykgkoooooook........",
            ".........koooooooogggggoooooooook.......",
            ".........kooooooooooooooooooooook.......",
            ".........kuuuuuuuuuuuuuuuuuuuuuk........",
            ".........kgggggggggggggggggggggk........",
            ".........kuuuuuuuuuuuuuuuuuuuuuk........",
            "..........kkkkkkkkkkkkkkkkkkkkkk........",
            "........................................",
            "........................................",
            ".........xxxxxxxxxxxxxxxxxxxxxx.........",
            "..........xxxxxxxxxxxxxxxxxxxx..........",
        ],
        fx: [
            "......p.................................",
            ".....ppp...........................p....",
            "......p...........................pap...",
            "...................................p....",
            "........................................",
            "..................................p.....",
            ".................................pgp....",
            "..................................p.....",
            ".....p..................................",
            "....ppp.................................",
            ".....p..................................",
        ],
        fxClass: "ill-px-twinkle",
        oy: 3,
    },
    // 5. Blue-rimmed magnifying glass + peeking golden ? pixel star
    "no-results": {
        base: [
            "........................................",
            "........................................",
            "..........kkkkkkkkkk....................",
            "........kkbbbbbbbbbbkk..................",
            ".......kbwwwwwwwwwwwwbk.................",
            "......kbwwppbbbbbbbbwwbk................",
            "......kbwpbbmmmmmmmmbwbk................",
            ".....kbwpbmmmmmmmmmmmbwbk...............",
            ".....kbwbmmmmmmmmmmmmbwbk...............",
            ".....kbwbmmmmmmmmmmmmbwbk...............",
            ".....kbwbmmmmmmmmmmmmbwbk...............",
            "......kbwbmmmmmmmmmmbwbk................",
            "......kbwwbmmmmmmmmbwwbk................",
            ".......kbwwbbbbbbbbwwbk.................",
            "........kkddddddddddkk..................",
            "..........kkkkkkkkkk.kk.................",
            "......................kggk..............",
            ".......................koyyk............",
            "........................koyyk...........",
            ".........................koyyk..........",
            "..........................kuyyk.........",
            "...........................kuuk.........",
            "............................kkk.........",
            "........................................",
            "........xxxxxxxxxxxxxxx.................",
        ],
        fx: [
            "........................kggk............",
            ".......................kgyygk...........",
            ".......................kgwkgk...........",
            "........................kggk............",
            ".........................k..............",
            "........................kggk............",
            ".........................kk.............",
            "........................................",
            ".....p..................................",
            "....pap.................................",
            ".....p..................................",
        ],
        fxClass: "ill-px-bob",
        oy: 2,
    },
    // 6. Handheld brass compass with stepped ruby/ivory needle
    "not-found": {
        base: [
            "........................................",
            "........................................",
            "..................kkkk..................",
            ".................kgwwgk.................",
            ".................kggggk.................",
            "..............kkkkkkkkkkkk..............",
            "............kkggggggggggggkk............",
            "..........kkgwwwwwwwwwwwwwwgkk..........",
            ".........kgwmmmmmmmkkmmmmmmmwgk.........",
            "........kgwmmmmmmmmmmbmmmmmmmwgk........",
            "........kgwmmmmmmmmmmmmmmmmmmwgk........",
            ".......kgwmmmmmmmmmmmmmmmmmmmmwgk.......",
            ".......kgwmkkmmmmmmmmmmmmmmkkmwgk.......",
            ".......kgwmmmmmmmmmmmmmmmmmmmmwgk.......",
            "........kgwmmmmmmmmmmmmmmmmmmwgk........",
            "........kgwmmmmmmmmmmmmmmmmmmwgk........",
            ".........kgwssssssskkssssssswgk.........",
            "..........kkgyyyyyyyyyyyyyygkk..........",
            "............kkyyyyyyyyyyyyk.............",
            "..............kkkkkkkkkkkk..............",
            "........................................",
            "........................................",
            "...........xxxxxxxxxxxxxxxxxx...........",
            ".............xxxxxxxxxxxxxx.............",
        ],
        fx: [
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "........................................",
            "......................kk................",
            ".....................krrk...............",
            "....................krrpk...............",
            "...................krrk.................",
            "..................kggk..................",
            ".................kwwk...................",
            "................kmmk....................",
            "................kkk.....................",
        ],
        fxClass: "ill-px-tilt",
        oy: 2,
    },
    // 7. Chunky golden GBA padlock + tilted brass pixel key
    "auth-required": {
        base: [
            "........................................",
            "........................................",
            "...........kkkkkkkkkk...................",
            ".........kkwwwwmmmmmmkk.................",
            "........kwwmmssssssmmwwk................",
            "........kwms........smwk................",
            "........kwms........smwk................",
            "........kwms........smwk................",
            "......kkkkkkkkkkkkkkkkkkkk..............",
            ".....kggggggggggggggggggggk.............",
            ".....kgwwwwwwwwwwwwwwwwwwgk.............",
            ".....kggyyyyyyyyyyyyyyyyggk.............",
            ".....kggyyyyyykkkkgyyyyyggk.............",
            ".....kggyyyyykwwwwkyyyyyggk.............",
            ".....kggyyyyykkuukkyyyyyggk.............",
            ".....kggyyyyyykggkyyyyyyggk.............",
            ".....kggyyyyyykggkyyyyyyggk.............",
            ".....kggyyyyyyykkkyyyyyyggk.............",
            ".....kuyyyyyyyyyyyyyyyyyyuk.............",
            "......kkkkkkkkkkkkkkkkkkkk..............",
            "........................................",
            "........................................",
            ".....xxxxxxxxxxxxxxxxxxxxxx.............",
        ],
        fx: [
            "..............................kkkk......",
            ".............................kggggk.....",
            "............................kgywwygk....",
            "............................kgykkygk....",
            ".............................kggggk.....",
            "..............................kggk......",
            "..............................kgyk......",
            "..............................kgyk......",
            "..............................kgyggk....",
            "..............................kgyk......",
            "..............................kgyggk....",
            "...............................kkk......",
        ],
        fxClass: "ill-px-tilt",
        oy: 3,
    },
    // 8. Glitch-alert game cartridge with ruby ! badge & repair sparks
    "load-error": {
        base: [
            "........................................",
            "........................................",
            "...........kkkkkkkkkkkkkkkk.............",
            "..........kbbbbbbbbbbbbbbbbk............",
            "..........kbwwwwwwwwwwwwwwbk............",
            "..........kbwmrrrrrrrrrmwwbk............",
            "..........kbwmrwwwwwwrrmwwbk............",
            "..........kbwmrwwppwwrrmwwbk............",
            "..........kbwmrwwppwwrrmwwbk............",
            "..........kbwmrwwppwwrrmwwbk............",
            "..........kbwmrwwwwwwrrmwwbk............",
            "..........kbwmrwwppwwrrmwwbk............",
            "..........kbwmrwwwwwwrrmwwbk............",
            "..........kbwmrrrrrrrrrmwwbk............",
            "..........kbwmmmmmmmmmmmmwbk............",
            "..........kddddddddddddddddk............",
            "..........kdddddkddkddddkddk............",
            "..........kdddddkddkddddkddk............",
            "..........kggkggkggkggkggkgk............",
            "...........kkkkkkkkkkkkkkkk.............",
            "........................................",
            "........................................",
            "..........xxxxxxxxxxxxxxxxxx............",
            "...........xxxxxxxxxxxxxxxx.............",
        ],
        fx: [
            "................................p.......",
            "...............................pgp......",
            "..............................pgwgp.....",
            "...............................pgp......",
            "................................p.......",
            "........................................",
            "......p.................................",
            ".....prp................................",
            "......p.................................",
            "........................................",
            "..................................g.....",
            ".................................gyg....",
        ],
        fxClass: "ill-px-twinkle",
        oy: 3,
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
