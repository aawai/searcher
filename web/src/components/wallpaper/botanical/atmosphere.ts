import { clamp, easeOutCubic, isCompactBotanicalViewport } from "./physics.ts";
import { fillRadialWash, type GradientStop } from "./strokes.ts";
import type { BotanicalPalette } from "./types.ts";

export function drawAtmosphericStage(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    scale: number,
    pal: BotanicalPalette,
    rawProgress: number,
    embedded: boolean,
    sceneSide: "left" | "right" = "right",
): void {
    if (pal.overPhoto || pal.solidSurface || rawProgress <= 0.06) return;
    const stageFade = easeOutCubic(clamp((rawProgress - 0.06) / 0.58, 0, 1)) *
        (embedded ? 0.68 : 1);
    if (stageFade <= 0.01) return;

    const isNarrow = isCompactBotanicalViewport(width, height, embedded);
    const sideX = (rightOffset: number) =>
        sceneSide === "left" ? rightOffset : width - rightOffset;

    // 宋元折枝「计白当黑 · 无痕烘染」：去除具象远山与月轮轮廓，在生长侧与天头右肩铺设温润宣纸气韵微晕
    const bokashiZones = [
        {
            x: sideX((isNarrow ? 82 : 165) * scale),
            y: isNarrow ? height * 0.17 : 112 * scale,
            rx: (isNarrow ? 240 : 420) * scale,
            ry: (isNarrow ? 148 : 240) * scale,
            lightInkA: 0.018,
            darkAirA: 0.026,
            darkSubA: 0.018,
            useAccentWash: false,
        },
        {
            x: sideX((isNarrow ? 96 : 190) * scale),
            y: height - (isNarrow ? 135 : 145) * scale,
            rx: (isNarrow ? 215 : 440) * scale,
            ry: (isNarrow ? 132 : 250) * scale,
            lightInkA: 0.014,
            darkAirA: 0.018,
            darkSubA: 0.016,
            useAccentWash: false,
        },
        {
            x: sideX((isNarrow ? 155 : 455) * scale),
            y: isNarrow ? height * 0.29 : height * 0.41,
            rx: (isNarrow ? 225 : 360) * scale,
            ry: (isNarrow ? 138 : 198) * scale,
            lightInkA: 0.010,
            darkAirA: 0.016,
            darkSubA: 0.022,
            useAccentWash: true,
        },
    ];

    for (const z of bokashiZones) {
        ctx.save();
        if (pal.isDark) ctx.globalCompositeOperation = "screen";
        ctx.translate(z.x, z.y);
        ctx.scale(1, z.ry / Math.max(1, z.rx));
        const stops: GradientStop[] = z.useAccentWash
            ? [
                [
                    0,
                    pal.wash(
                        "accent",
                        (pal.isDark ? 0.036 : 0.018) * stageFade,
                    ),
                ],
                [
                    0.52,
                    pal.wash(
                        "sub",
                        (pal.isDark ? 0.020 : 0.009) * stageFade,
                    ),
                ],
                [1, pal.wash("sub", 0)],
            ]
            : pal.isDark
            ? [
                [0, `rgba(214,226,246,${(z.darkAirA * stageFade).toFixed(4)})`],
                [0.48, pal.wash("sub", z.darkSubA * stageFade)],
                [1, "rgba(214,226,246,0)"],
            ]
            : [
                [0, pal.wash("sub", z.lightInkA * 0.72 * stageFade)],
                [0.38, pal.wash("sub", z.lightInkA * 0.34 * stageFade)],
                [0.72, pal.wash("sub", z.lightInkA * 0.08 * stageFade)],
                [1, pal.wash("sub", 0)],
            ];
        ctx.beginPath();
        ctx.arc(0, 0, z.rx, 0, Math.PI * 2);
        fillRadialWash(ctx, 0, 0, 1, 0, 0, Math.max(2, z.rx), stops);
        ctx.restore();
    }
}
