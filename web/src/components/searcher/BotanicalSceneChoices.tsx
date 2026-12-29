import {
    type BotanicalSpecies,
    normalizeBotanicalSpecies,
} from "@shared/wallpaper.ts";
import {
    BOTANICAL_SCENE_CHOICES,
    BOTANICAL_SPECIES_NOTES,
} from "../wallpaper/wallpaper-choices.ts";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.tsx";

export interface BotanicalSceneChoicesProps {
    value: BotanicalSpecies | null;
    onValueChange: (next: BotanicalSpecies) => void;
    onPreviewSpecies?: (species: BotanicalSpecies | null) => void;
    showCaptions?: boolean;
    className?: string;
    label?: string;
    testId?: string;
    itemTestIdPrefix?: string;
}

const EUCALYPTUS_LEAVES: readonly [string, number, string?][] = [
    [
        "M32 25 C27 22 23 25 24 29 C26 32 31 30 32 25 Z",
        0.54,
        "M32 25 Q28 26.8 25.5 28.2",
    ],
    [
        "M34 21 C38 17 42 19 41 23 C39 26 35 25 34 21 Z",
        0.46,
    ],
    [
        "M27 18 C21 15 17 19 19 23 C22 26 27 23 27 18 Z",
        0.72,
        "M27 18 Q23 19.6 20.5 21.4",
    ],
    [
        "M29 15 C32 10 37 11 36 15 C34.5 18 30.5 17.5 29 15 Z",
        0.56,
    ],
    [
        "M22 12 C17 9 13 11 14.5 14.5 C16.5 17 20.5 15.5 22 12 Z",
        0.64,
        "M22 12 Q18 12.2 16 13.4",
    ],
    [
        "M17 8 C13 6 11 8 12.5 10.5 C14.5 11.8 16.5 10.2 17 8 Z",
        0.76,
    ],
];

const PLUM_PETALS: readonly [number, number, number][] = [
    [0, -4.2, 0.74],
    [4, -1.3, 0.66],
    [2.5, 3.4, 0.72],
    [-2.5, 3.4, 0.64],
    [-4, -1.3, 0.76],
];

const FERN_FRONDS: readonly [string, number][] = [
    ["M37 29 Q30 26.8 24 29 Q30 30.8 37 29 Z", 0.44],
    ["M34.5 24.5 Q26.5 21.8 19.5 24.2 Q26.8 26.5 34.5 24.5 Z", 0.56],
    ["M31 20 Q22 16.8 14.5 19.2 Q22.5 21.4 31 20 Z", 0.66],
    ["M26.5 15.8 Q18.2 12.2 11 14.2 Q18.6 16.8 26.5 15.8 Z", 0.74],
    ["M20.8 12.2 Q14.2 9.2 8.5 10.6 Q14.4 12.8 20.8 12.2 Z", 0.62],
    ["M36 25.5 Q38.2 20.2 42.5 17.4 Q40.6 22.0 36 25.5 Z", 0.46],
    ["M32.5 20.5 Q34.8 14.8 39.6 11.8 Q37.4 16.6 32.5 20.5 Z", 0.56],
    ["M28 16 Q30.4 10.6 35 8.0 Q32.8 12.6 28 16 Z", 0.64],
    ["M22.5 12.4 Q24.4 8.0 28.4 6.0 Q26.4 9.8 22.5 12.4 Z", 0.56],
];

/**
 * Miniature botanical specimen silhouette rendered as crisp inline SVG.
 * Uses only CSS custom properties (`--botanical-ink`, `--botanical-pigment`)
 * so it stays zero-cost on the initial bundle and adapts to light/dark/high-contrast.
 */
export function BotanicalSpeciesGlyph({ species }: { species: BotanicalSpecies }) {
    const content = (() => {
        switch (species) {
            case "auto":
                return (
                    <>
                        <circle
                            cx="14"
                            cy="12"
                            r="5.2"
                            fill="var(--botanical-pigment)"
                            fillOpacity="0.22"
                        />
                        <path
                            d="M14 5.2 A6.8 6.8 0 1 1 7.6 14.3"
                            fill="none"
                            stroke="var(--botanical-pigment)"
                            strokeWidth="1.25"
                            strokeLinecap="round"
                        />
                        <circle
                            cx="14"
                            cy="12"
                            r="1.7"
                            fill="var(--botanical-pigment)"
                        />
                        <path
                            d="M44 35 Q33 27 25 16"
                            fill="none"
                            stroke="var(--botanical-ink)"
                            strokeWidth="1.35"
                            strokeLinecap="round"
                        />
                        <path
                            d="M27 19 C22 15 22 10 27 9 C30 13 30 16 27 19 Z"
                            fill="var(--botanical-pigment)"
                            fillOpacity="0.62"
                        />
                        <path
                            d="M32 25 C34 19 39 18 41 21 C38 25 35 26 32 25 Z"
                            fill="var(--botanical-pigment)"
                            fillOpacity="0.45"
                        />
                    </>
                );
            case "ginkgo":
                return (
                    <>
                        <path
                            d="M44 35 Q35 25 25 14 M34 25 Q26 24 20 22"
                            fill="none"
                            stroke="var(--botanical-ink)"
                            strokeWidth="1.3"
                            strokeLinecap="round"
                        />
                        <path
                            d="M25 14 L15 9 C14 5 18 3 22 5 L23.5 7.5 L25.5 4.8 C29.5 4 32 7 30 11 Z"
                            fill="var(--botanical-pigment)"
                            fillOpacity="0.68"
                        />
                        <path
                            d="M25 14 L19 7 M25 14 L23 6.5 M25 14 L27.5 7.5"
                            fill="none"
                            stroke="var(--botanical-ink)"
                            strokeWidth="0.65"
                            strokeOpacity="0.65"
                            strokeLinecap="round"
                        />
                        <path
                            d="M20 22 L11 21 C9 18 11 14 15 15 L17 17.5 L18 14.8 C21 15 23 18 21.5 21 Z"
                            fill="var(--botanical-pigment)"
                            fillOpacity="0.52"
                        />
                        <path
                            d="M20 22 L13.5 18 M20 22 L16.5 17"
                            fill="none"
                            stroke="var(--botanical-ink)"
                            strokeWidth="0.6"
                            strokeOpacity="0.55"
                            strokeLinecap="round"
                        />
                    </>
                );
            case "maple":
                return (
                    <>
                        <path
                            d="M44 35 Q39 27 33 23 Q24 20 15 21 M33 23 Q30 16 25 12"
                            fill="none"
                            stroke="var(--botanical-ink)"
                            strokeWidth="1.3"
                            strokeLinecap="round"
                        />
                        <path
                            d="M25 12 C23.8 8.8 25.2 5.4 28.4 4.2 C28.2 7.4 27 9.8 26.8 10.6 C29.4 8.4 33 8.4 34.8 10.8 C31.8 12.6 29.2 13.2 27.6 13.4 C29.4 15 30 17.8 28.4 20 C26.6 18 25.4 16 24.8 14.8 C23 17 19.8 18 17.2 17 C19.4 15 21.4 13.8 22.8 13.2 C19.6 12.8 17.2 10.8 16.4 8 C19.6 8.4 22 9.8 23.6 11.2 C22.8 8.4 23.4 5.8 25.2 4.2 C25.8 7 25.8 9.6 25 12 Z"
                            fill="var(--botanical-pigment)"
                            fillOpacity="0.72"
                        />
                        <path
                            d="M25 12 L27.5 6.4 M25 12 L32 10.8 M25 12 L18.8 9.4 M25 12 L19.6 15.8"
                            fill="none"
                            stroke="var(--botanical-ink)"
                            strokeWidth="0.56"
                            strokeOpacity="0.48"
                            strokeLinecap="round"
                        />
                        <path
                            d="M15 21 C13.8 18.6 14.6 16 16.8 15 C17 17.2 16.4 18.8 16.4 19.4 C18.2 18 20.6 18.4 21.6 20.2 C19.6 21.4 17.8 21.8 16.6 21.8 C17.8 23.2 17.8 25.4 16.2 26.8 C14.8 25.2 14.2 23.6 14 22.6 C12 24 9.6 24.4 7.8 23.2 C9.8 21.8 11.4 21.2 12.8 21 C10.6 20.4 9 18.8 8.6 16.8 C11 17.2 13 18.8 15 21 Z"
                            fill="var(--botanical-pigment)"
                            fillOpacity="0.48"
                        />
                    </>
                );
            case "eucalyptus":
                return (
                    <>
                        <path
                            d="M41 35 Q33 21 17 8 M31 22 Q24 22 18 23"
                            fill="none"
                            stroke="var(--botanical-ink)"
                            strokeWidth="1.2"
                            strokeLinecap="round"
                        />
                        {EUCALYPTUS_LEAVES.map(([d, op, vein], i) => (
                            <g key={i}>
                                <path
                                    d={d}
                                    fill="var(--botanical-pigment)"
                                    fillOpacity={op}
                                />
                                {vein && (
                                    <path
                                        d={vein}
                                        fill="none"
                                        stroke="var(--botanical-ink)"
                                        strokeWidth="0.5"
                                        strokeOpacity="0.38"
                                        strokeLinecap="round"
                                    />
                                )}
                            </g>
                        ))}
                    </>
                );
            case "plum":
                return (
                    <>
                        <path
                            d="M45 35 L34 23 L27 21 L12 13 M34 23 L33 10"
                            fill="none"
                            stroke="var(--botanical-ink)"
                            strokeWidth="1.45"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        <g transform="translate(23 17)">
                            {PLUM_PETALS.map(([cx, cy, op]) => (
                                <circle
                                    key={`${cx}-${cy}`}
                                    cx={cx}
                                    cy={cy}
                                    r="3.1"
                                    fill="var(--botanical-pigment)"
                                    fillOpacity={op}
                                />
                            ))}
                            <circle
                                cx="0"
                                cy="0"
                                r="1.4"
                                fill="var(--botanical-ink)"
                            />
                        </g>
                        <circle
                            cx="12.5"
                            cy="12.5"
                            r="2.1"
                            fill="var(--botanical-pigment)"
                            fillOpacity="0.78"
                        />
                        <circle
                            cx="33"
                            cy="10"
                            r="2.4"
                            fill="var(--botanical-pigment)"
                            fillOpacity="0.66"
                        />
                    </>
                );
            case "fern":
                return (
                    <>
                        <path
                            d="M42 35 Q34 18 9 8.5"
                            fill="none"
                            stroke="var(--botanical-ink)"
                            strokeWidth="1.15"
                            strokeLinecap="round"
                        />
                        {FERN_FRONDS.map(([d, op], i) => (
                            <path
                                key={i}
                                d={d}
                                fill="var(--botanical-pigment)"
                                fillOpacity={op}
                            />
                        ))}
                    </>
                );
        }
    })();
    return (
        <svg
            viewBox="0 0 48 36"
            className="botanical-choice-glyph"
            aria-hidden="true"
            focusable="false"
        >
            {content}
        </svg>
    );
}

/**
 * Six botanical illustration choices as a single row of miniature specimen
 * preview tiles, sharing the same visual grammar as `ThemeChoices` and the
 * quick wallpaper strip.
 */
export function BotanicalSceneChoices({
    value,
    onValueChange,
    onPreviewSpecies,
    showCaptions = true,
    className,
    label = "插画枝型",
    testId,
    itemTestIdPrefix,
}: BotanicalSceneChoicesProps) {
    return (
        <RadioGroup
            className={className
                ? `botanical-choices ${className}`
                : "botanical-choices"}
            value={value ?? ""}
            onValueChange={(next) => {
                const species = normalizeBotanicalSpecies(next);
                if (!species) return;
                onValueChange(species);
            }}
            aria-label={label}
            data-testid={testId}
        >
            {BOTANICAL_SCENE_CHOICES.map(([id, caption]) => (
                <RadioGroupItem
                    key={id}
                    value={id}
                    className="botanical-choice"
                    data-species={id}
                    aria-label={`${caption}：${BOTANICAL_SPECIES_NOTES[id]}`}
                    title={BOTANICAL_SPECIES_NOTES[id]}
                    data-testid={itemTestIdPrefix
                        ? `${itemTestIdPrefix}-${id}`
                        : undefined}
                    onMouseEnter={() => onPreviewSpecies?.(id)}
                    onMouseLeave={() => onPreviewSpecies?.(null)}
                    onFocus={() => onPreviewSpecies?.(id)}
                    onBlur={() => onPreviewSpecies?.(null)}
                >
                    <span
                        className="botanical-choice-preview"
                        aria-hidden="true"
                    >
                        <BotanicalSpeciesGlyph species={id} />
                    </span>
                    {showCaptions && (
                        <span
                            className="botanical-choice-caption"
                            aria-hidden="true"
                        >
                            {caption}
                        </span>
                    )}
                </RadioGroupItem>
            ))}
        </RadioGroup>
    );
}
