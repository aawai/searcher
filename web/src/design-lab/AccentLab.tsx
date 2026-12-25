import {
    type ChangeEvent,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { Link } from "react-router-dom";
import {
    type AccentPreference,
    ACCENTS,
    isOpaqueVisualStyle,
    normalizeVisualStyle,
    type VisualStyle,
} from "@shared/contracts.ts";
import { type Appearance, useAppearance } from "../app/state.tsx";
import { accentLabel } from "../components/searcher/accent-label.ts";
import { PageHeader } from "../components/searcher/PageHeader.tsx";
import { PageShell } from "../components/searcher/PageShell.tsx";
import { Section } from "../components/searcher/semantic.tsx";
import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group.tsx";
import { Switch } from "../components/ui/switch.tsx";
import { WallpaperSurface } from "../components/wallpaper/WallpaperSurface.tsx";
import {
    applyWallpaperAccent,
    useWallpaperAccent,
} from "../components/wallpaper/wallpaper-accent-source.ts";
import {
    accentContrast,
    type AccentPalette,
    resolveStyledWallpaperAccent,
} from "../design-system/wallpaper-accent.ts";
import { applyResolvedTheme, resolveTheme } from "../design-system/theme.ts";
import { ThemeChoices } from "../components/searcher/ThemeChoices.tsx";
import "./design-lab.css";
import "./accent-lab.css";

type Rgb = readonly [number, number, number];
type Band = { readonly until: number; readonly color: Rgb };

/** Procedural "photos": horizontal bands with per-pixel jitter, plus point lights. */
const PAINTED: readonly {
    id: string;
    label: string;
    bands: readonly Band[];
    jitter: number;
    lights?: Rgb;
    split?: Rgb;
}[] = [
    {
        id: "dawn",
        label: "晨曦海岸",
        bands: [
            { until: 0.35, color: [244, 170, 120] },
            { until: 0.55, color: [236, 196, 170] },
            { until: 1, color: [44, 92, 150] },
        ],
        jitter: 30,
    },
    {
        id: "forest",
        label: "森林",
        bands: [
            { until: 0.25, color: [190, 210, 200] },
            { until: 1, color: [46, 104, 54] },
        ],
        jitter: 50,
    },
    {
        id: "night",
        label: "城市夜景",
        bands: [{ until: 1, color: [12, 18, 40] }],
        jitter: 12,
        lights: [255, 196, 90],
    },
    {
        id: "neon",
        label: "霓虹",
        bands: [
            { until: 0.5, color: [236, 20, 190] },
            { until: 1, color: [20, 220, 240] },
        ],
        jitter: 10,
    },
    {
        id: "split",
        label: "红蓝对开",
        bands: [{ until: 1, color: [214, 40, 40] }],
        jitter: 8,
        split: [36, 70, 214],
    },
    {
        id: "black",
        label: "纯黑",
        bands: [{ until: 1, color: [0, 0, 0] }],
        jitter: 0,
    },
    {
        id: "white",
        label: "纯白",
        bands: [{ until: 1, color: [255, 255, 255] }],
        jitter: 0,
    },
];

function paint(sample: (typeof PAINTED)[number]): string {
    const width = 320;
    const height = 180;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return "";
    const image = context.createImageData(width, height);
    let state = 7;
    const random = () => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state / 2147483648;
    };
    for (let y = 0; y < height; y++) {
        const band = sample.bands.find((b) => y / height <= b.until) ??
            sample.bands[sample.bands.length - 1];
        for (let x = 0; x < width; x++) {
            let color = sample.split && x >= width / 2
                ? sample.split
                : band.color;
            if (sample.lights && random() < 0.03) color = sample.lights;
            const jitter = (random() - 0.5) * sample.jitter;
            image.data.set(
                [...color.map((v) => v + jitter), 255],
                (y * width + x) * 4,
            );
        }
    }
    context.putImageData(image, 0, 0);
    return canvas.toDataURL("image/png");
}

function PaletteTable(
    {
        theme,
        palette,
        visualStyle,
    }: {
        theme: "light" | "dark";
        palette: AccentPalette;
        visualStyle: VisualStyle;
    },
) {
    return (
        <table className="accent-lab-table border-collapse tabular-nums" data-testid={`accent-lab-${theme}`}>
            <caption>
                {`${
                    theme === "light"
                        ? "浅色"
                        : "深色"
                } · 强调色 ${palette.accent} · 前景 ${palette.foreground}`}
            </caption>
            <tbody>
                {accentContrast(theme, palette, visualStyle).map((check) => (
                    <tr
                        key={check.label}
                        data-pass={check.ratio >= check.minimum}
                    >
                        <th scope="row">{check.label}</th>
                        <td>{check.ratio.toFixed(2)}:1</td>
                        <td>≥ {check.minimum}:1</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

/** Prototype for #241 S: the accent follows the full wallpaper with centre weighting. */
export default function AccentLab() {
    const { appearance: saved } = useAppearance();
    const [theme, setTheme] = useState<Appearance["theme"]>(saved.theme);
    const [samples, setSamples] = useState<
        { id: string; label: string; source: string }[]
    >([]);
    const [source, setSource] = useState("");
    const [remote, setRemote] = useState("");
    const [choice, setChoice] = useState<AccentPreference>("wallpaper");
    const [visualStyle, setVisualStyle] = useState<VisualStyle>(
        saved.visualStyle,
    );
    const [checked, setChecked] = useState(true);
    const fileInput = useRef<HTMLInputElement>(null);
    const rawDerived = useWallpaperAccent(source);
    const derived = useMemo(
        () =>
            rawDerived
                ? resolveStyledWallpaperAccent(rawDerived, visualStyle)
                : null,
        [rawDerived, visualStyle],
    );

    useEffect(() => {
        const painted = PAINTED.map((sample) => ({
            id: sample.id,
            label: sample.label,
            source: paint(sample),
        }));
        setSamples(painted);
        setSource(painted[0].source);
    }, []);

    useEffect(() => {
        const root = document.documentElement;
        const original = {
            theme: root.dataset.theme,
            contrast: root.dataset.contrast,
            accent: root.dataset.accent,
            visualStyle: root.dataset.visualStyle,
            visualOpaque: root.dataset.visualOpaque,
        };
        // AppState owns the production pair on <html>; put it back on leave.
        const inline = root.style.cssText;
        return () => {
            root.style.cssText = inline;
            for (const [key, value] of Object.entries(original)) {
                if (value === undefined) delete root.dataset[key];
                else root.dataset[key] = value;
            }
        };
    }, []);

    useEffect(() => {
        const root = document.documentElement;
        applyResolvedTheme(
            root,
            resolveTheme(
                theme,
                matchMedia("(prefers-color-scheme: dark)").matches,
            ),
        );
        root.dataset.accent = choice;
        if (visualStyle !== "standard") {
            root.dataset.visualStyle = visualStyle;
        } else {
            delete root.dataset.visualStyle;
        }
        if (isOpaqueVisualStyle(visualStyle)) {
            root.dataset.visualOpaque = "true";
        } else {
            delete root.dataset.visualOpaque;
        }
        applyWallpaperAccent(root, derived);
    }, [theme, choice, visualStyle, derived]);

    const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.currentTarget.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result === "string") setSource(reader.result);
        };
        reader.readAsDataURL(file);
    };

    const status = !source
        ? "无壁纸：跟随壁纸时使用默认墨蓝"
        : !derived
        ? "无法读取壁纸像素（如远程图片未开放 CORS）：使用默认墨蓝"
        : derived.seed.chroma === 0
        ? "壁纸为中性色：派生中性强调色"
        : `色相 ${derived.seed.hue}° · 彩度 ${derived.seed.chroma}`;

    return (
        <PageShell archetype="workbench" className="design-lab-page accent-lab flex flex-col gap-6 min-w-0">
            <PageHeader title="壁纸取色" />
            <p>
                原型：强调色基于整张壁纸主色（以画面中心平滑软加权、与构图焦点解耦），按浅色 /
                深色分别校正对比度；手选强调色作为覆盖。
                <Link to="/design-lab">返回设计实验室</Link>
            </p>

            <Section title="壁纸">
                <RadioGroup
                    variant="segmented"
                    aria-label="示例壁纸"
                    value={samples.find((s) =>
                        s.source === source
                    )?.id ?? ""}
                    onValueChange={(id) => {
                        const next = samples.find((s) => s.id === id);
                        if (next) setSource(next.source);
                    }}
                >
                    {samples.map((sample) => (
                        <RadioGroupItem key={sample.id} value={sample.id}>
                            {sample.label}
                        </RadioGroupItem>
                    ))}
                </RadioGroup>
                <div className="design-lab-row flex flex-wrap items-center gap-3">
                    <Input
                        className="accent-lab-remote max-w-full"
                        placeholder="https:// 图片地址"
                        aria-label="图片地址"
                        value={remote}
                        onChange={(event) =>
                            setRemote(event.currentTarget.value)}
                    />
                    <Button
                        variant="outline"
                        onClick={() => setSource(remote.trim())}
                    >
                        使用地址
                    </Button>
                    <Button
                        variant="outline"
                        onClick={() => fileInput.current?.click()}
                    >
                        选择本地图片
                    </Button>
                    <input
                        ref={fileInput}
                        type="file"
                        hidden
                        accept="image/png,image/jpeg,image/webp,image/avif"
                        aria-label="本地图片"
                        onChange={pickFile}
                    />
                    <Button variant="ghost" onClick={() => setSource("")}>
                        移除壁纸
                    </Button>
                </div>
                <div className="accent-lab-stage relative w-full aspect-video overflow-hidden cursor-crosshair touch-none">
                    <WallpaperSurface
                        embedded
                        source={source}
                    />
                </div>
                <p
                    className="accent-lab-status m-0 text-[var(--muted)]"
                    data-testid="accent-lab-status"
                >
                    {status}
                </p>
            </Section>

            <Section title="强调色来源">
                <div className="design-lab-row flex flex-wrap items-center gap-3">
                    <RadioGroup
                        variant="swatch"
                        aria-label="强调色"
                        value={choice}
                        onValueChange={(next) =>
                            setChoice(next as typeof choice)}
                    >
                        <RadioGroupItem
                            value="wallpaper"
                            aria-label="跟随壁纸"
                            title="跟随壁纸"
                        >
                            <span
                                className="design-lab-swatch-dot block w-4 h-4 rounded-[var(--radius-pill)] bg-[var(--accent)]"
                                data-accent="wallpaper"
                                aria-hidden="true"
                            />
                        </RadioGroupItem>
                        {ACCENTS.map((item) => {
                            const label = accentLabel(item.id, visualStyle);
                            return (
                                <RadioGroupItem
                                    key={item.id}
                                    value={item.id}
                                    aria-label={label}
                                    title={label}
                                >
                                    <span
                                        className="design-lab-swatch-dot block w-4 h-4 rounded-[var(--radius-pill)] bg-[var(--accent)]"
                                        data-accent={item.id}
                                        aria-hidden="true"
                                    />
                                </RadioGroupItem>
                            );
                        })}
                    </RadioGroup>
                    <ThemeChoices value={theme} onValueChange={setTheme} />
                    <RadioGroup
                        variant="segmented"
                        aria-label="视觉风格"
                        value={visualStyle}
                        onValueChange={(next) =>
                            setVisualStyle(normalizeVisualStyle(next))}
                    >
                        <RadioGroupItem value="standard">标准</RadioGroupItem>
                        <RadioGroupItem value="vivid">撞色</RadioGroupItem>
                        <RadioGroupItem value="nocturne">画册</RadioGroupItem>
                        <RadioGroupItem value="retro">像素</RadioGroupItem>
                    </RadioGroup>
                </div>
                <div className="design-lab-row flex flex-wrap items-center gap-3">
                    <Button variant="default">主要操作</Button>
                    <Button variant="outline">次要操作</Button>
                    <Switch
                        checked={checked}
                        onCheckedChange={setChecked}
                        aria-label="示例开关"
                    />
                    <span className="accent-lab-ring px-3 py-1">焦点环</span>
                </div>
            </Section>

            <Section title="派生结果" id="accent-lab-palettes">
                {derived
                    ? (
                        <div className="accent-lab-palettes grid gap-4">
                            <PaletteTable
                                theme="light"
                                palette={derived.light}
                                visualStyle={visualStyle}
                            />
                            <PaletteTable
                                theme="dark"
                                palette={derived.dark}
                                visualStyle={visualStyle}
                            />
                        </div>
                    )
                    : <p>没有可读取的壁纸像素。</p>}
            </Section>
        </PageShell>
    );
}
