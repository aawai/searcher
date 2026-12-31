import { useEffect, useState } from "react";
import { geminiRatios, isCustomImageSize, openAiImageSize, type ImageTarget } from "@shared/ai/image-studio.ts";
import { Button } from "../../components/ui/button.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select.tsx";
import { supportsSize } from "./image-submission.ts";

const labels: Record<string, string> = { auto: "自动", "16:9": "16:9（横屏）", "9:16": "9:16（竖屏）" };
const counts = [1, 2, 3, 4].map((n) => ({ value: String(n), label: `${n} 张` }));

export function ImageSizes({ target, sizes, change }: {
    target: ImageTarget;
    sizes: string[];
    change: (sizes: string[]) => void;
}) {
    const selected = new Set(sizes);
    const multiple = selected.size > 1;
    const hasCustom = sizes.some((s) => s.includes("x"));
    const custom = !multiple && sizes[0].includes("x");
    const [customOpen, setCustomOpen] = useState(custom);
    useEffect(() => {
        if (custom) setCustomOpen(true);
    }, [custom]);
    const [width, height] = custom ? sizes[0].split("x") : ["", ""];
    const pixels = [...selected].map(openAiImageSize);
    const duplicate = target.supportsCustomSize && pixels.find((size, i) => pixels.indexOf(size) !== i);
    const unsupported = sizes.some((size) => !supportsSize(target, size));
    const replace = (size: string) => change(Array<string>(multiple ? 1 : sizes.length).fill(size));
    function toggle(size: string) {
        if (selected.has(size)) {
            if (multiple) change(sizes.filter((s) => s !== size));
        } else if (unsupported || hasCustom || selected.has("auto") || size === "auto" || (!multiple && sizes.length === 4)) {
            replace(size);
        } else if (sizes.length < 4) change([...sizes, size]);
    }
    return (
        <div className="image-studio-panel image-sizes">
            <div className="image-studio-tools">
                <span>尺寸比例</span>
                {geminiRatios.filter((size) => target.sizes.includes(size)).map((size) => (
                    <Button key={size} size="sm" aria-pressed={selected.has(size)}
                        variant={selected.has(size) ? "default" : "outline"}
                        disabled={multiple && !hasCustom && !unsupported && sizes.length === 4 && !selected.has(size) && size !== "auto"}
                        onClick={() => toggle(size)}>
                        {labels[size] ?? size}{multiple && selected.has(size) && ` ×${sizes.filter((s) => s === size).length}`}
                    </Button>
                ))}
                {!multiple && <Select items={counts} value={String(sizes.length)} onValueChange={(value) => {
                    if (value) change(Array<string>(Number(value)).fill(sizes[0]));
                }}>
                    <SelectTrigger aria-label="张数"><SelectValue /></SelectTrigger>
                    <SelectContent>{counts.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
                </Select>}
            </div>
            {multiple && hasCustom && (
                <p role="status">
                    当前包含多组自定义尺寸：{sizes.join(" · ")}
                    <Button size="sm" variant="ghost" onClick={() => change(["auto"])}>重置为自动</Button>
                </p>
            )}
            {target.supportsCustomSize && (
                <details open={customOpen} onToggle={(e) => setCustomOpen(e.currentTarget.open)}>
                    <summary>自定义尺寸（宽×高）</summary>
                    <div className="image-studio-fields">
                        <label>宽度（像素）<input type="number" min={256} max={4096} value={width} onInput={(e) => replace(`${e.currentTarget.value}x${height}`)} /></label>
                        <label>高度（像素）<input type="number" min={256} max={4096} value={height} onInput={(e) => replace(`${width}x${e.currentTarget.value}`)} /></label>
                    </div>
                    <p>宽高均为 256–4096 像素。</p>
                </details>
            )}
            {unsupported && <p role="alert">{custom && target.supportsCustomSize && !isCustomImageSize(sizes[0]) ? "请填写有效的宽度和高度。" : "此模型不支持所选尺寸，请重新选择。"}</p>}
            {duplicate && <p role="status">所选比例中有多项会生成相同尺寸（{duplicate}）。</p>}
        </div>
    );
}
