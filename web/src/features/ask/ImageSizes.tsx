import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { geminiRatios, isCustomImageSize, openAiImageSize, type ImageTarget } from "@shared/ai/image-studio.ts";
import { Button, buttonVariants } from "../../components/ui/button.tsx";
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup,
    DropdownMenuRadioItem, DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from "../../components/ui/popover.tsx";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { supportsSize } from "./image-submission.ts";
import "./image-sizes.css";

const labels: Record<string, string> = { auto: "自动", "16:9": "16:9（横屏）", "9:16": "9:16（竖屏）" };
const counts = [1, 2, 3, 4];
const trigger = buttonVariants({ className: "image-sizes__trigger" });

function RatioShape({ size }: { size: string }) {
    const [width, height] = size.split(/[:x]/).map(Number);
    if (!(width > 0 && height > 0)) return <span className="image-sizes__auto" aria-hidden="true" />;
    const scale = 16 / Math.max(width, height);
    const w = Math.max(2, Math.round(width * scale));
    const h = Math.max(2, Math.round(height * scale));
    return (
        <svg viewBox="0 0 20 20" aria-hidden="true" className="icon-md">
            <rect x={10 - w / 2} y={10 - h / 2} width={w} height={h} fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
    );
}

function Chevron() {
    return <ChromeIcon name="chevron-down" fallback={ChevronDown} size="1em" className="icon-sm" aria-hidden="true" />;
}

export function ImageSizes({ target, sizes, change }: {
    target: ImageTarget;
    sizes: string[];
    change: (sizes: string[]) => void;
}) {
    const [moreOpen, setMoreOpen] = useState(false);
    const helpId = useId();
    const noticeId = useId();
    const ratios = geminiRatios.filter((size) => target.sizes.includes(size));
    const selected = new Set(sizes);
    const multiple = selected.size > 1;
    const hasCustom = sizes.some((size) => size.includes("x"));
    const custom = !multiple && hasCustom;
    const [width, height] = custom ? sizes[0].split("x") : ["", ""];
    const invalidPixels = custom && target.supportsCustomSize && !isCustomImageSize(sizes[0]);
    const unsupported = sizes.some((size) => !supportsSize(target, size));
    const pixels = target.supportsCustomSize && multiple ? [...selected].map(openAiImageSize) : [];
    const duplicate = pixels.find((size, i) => pixels.indexOf(size) !== i);
    const error = invalidPixels ? "请填写有效的宽度和高度。" : unsupported ? "此模型不支持所选尺寸，请重新选择。" : null;
    const notice = (error || duplicate) && <p id={noticeId} role={error ? "alert" : "status"}>
        {error ?? `所选比例中有多项会生成相同尺寸（${duplicate}）。`}
    </p>;
    const summary = multiple ? "组合" : custom ? "自定义" : sizes[0] === "auto" ? "自动" : sizes[0];
    const pixelHelp = invalidPixels ? `${helpId} ${noticeId}` : helpId;
    const replace = (size: string) => change(Array<string>(multiple ? 1 : sizes.length).fill(size));
    const full = sizes.length === 4 && !hasCustom && !unsupported && !selected.has("auto");
    function toggle(size: string) {
        if (size === "auto" || selected.has("auto") || unsupported || hasCustom) {
            replace(size);
        } else if (selected.has(size)) {
            if (multiple) change(sizes.filter((s) => s !== size));
        } else if (!full) change([...sizes, size]);
    }
    return (
        <div className="image-sizes">
            <DropdownMenu>
                <DropdownMenuTrigger className={trigger} data-hit-axis="y" data-ask-action="image-ratio"
                    aria-label={`尺寸比例：${summary}`} aria-describedby={error || duplicate ? noticeId : undefined}>
                    <RatioShape size={multiple ? "auto" : sizes[0]} />{summary}<Chevron />
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" className="image-sizes__menu" aria-label="尺寸比例">
                    <DropdownMenuRadioGroup value={multiple ? "" : sizes[0]} onValueChange={replace}>
                        {ratios.map((size) => (
                            <DropdownMenuRadioItem className="touch-target" data-hit-axis="y" key={size} value={size} data-ask-size={size} closeOnSelect>
                                <RatioShape size={size} />{labels[size] ?? size}
                                {target.supportsCustomSize && openAiImageSize(size) !== size && <span className="image-sizes__hint">{openAiImageSize(size)}</span>}
                            </DropdownMenuRadioItem>
                        ))}
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
                <DropdownMenuTrigger className={trigger} data-hit-axis="y" data-ask-action="image-count" disabled={multiple}
                    aria-label={`张数：${sizes.length} 张${multiple ? "，由组合决定" : ""}`}>
                    {sizes.length} 张{!multiple && <Chevron />}
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="center" className="image-sizes__menu image-sizes__counts" aria-label="张数">
                    <DropdownMenuRadioGroup value={String(sizes.length)} onValueChange={(value) => change(Array<string>(Number(value)).fill(sizes[0]))}>
                        {counts.map((count) => (
                            <DropdownMenuRadioItem className="touch-target" data-hit-axis="y" key={count} value={String(count)} data-ask-count={count} closeOnSelect>{count} 张</DropdownMenuRadioItem>
                        ))}
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>
            <Popover open={moreOpen} onOpenChange={setMoreOpen}>
                <PopoverTrigger className={trigger} data-hit-axis="y" data-ask-action="image-more" aria-label="更多参数">更多<Chevron /></PopoverTrigger>
                <PopoverContent className="image-sizes__panel" align="center">
                    <PopoverTitle>多比例组合</PopoverTitle>
                    <p className="image-sizes__hint">已选 {sizes.length} / 4 张。{full && !multiple ? "请先减少张数再组合。" : "选择自动会取消指定比例。"}</p>
                    <div className="image-sizes__ratios">
                        {ratios.map((size) => (
                            <Button key={size} data-hit-axis="y" data-ask-size={size} aria-pressed={selected.has(size)}
                                disabled={full && !selected.has(size) && size !== "auto"} onClick={() => toggle(size)}>
                                {size === "auto" ? "自动" : size}
                                {selected.has(size) && <span>×{sizes.filter((s) => s === size).length}</span>}
                            </Button>
                        ))}
                    </div>
                    {multiple && hasCustom && <p>当前尺寸：{sizes.join(" · ")}</p>}
                    {target.supportsCustomSize && <fieldset>
                        <legend>自定义尺寸（像素）</legend>
                        <p className="image-sizes__hint" id={helpId}>宽高均为 256–4096 像素，填写后替换比例组合。</p>
                        <div className="image-sizes__fields">
                            <label>宽度<Input type="number" inputMode="numeric" min={256} max={4096} value={width}
                                aria-label="宽度（像素）" aria-describedby={pixelHelp} aria-invalid={invalidPixels}
                                onValueChange={(value) => replace(`${value}x${height}`)} /></label>
                            <label>高度<Input type="number" inputMode="numeric" min={256} max={4096} value={height}
                                aria-label="高度（像素）" aria-describedby={pixelHelp} aria-invalid={invalidPixels}
                                onValueChange={(value) => replace(`${width}x${value}`)} /></label>
                        </div>
                    </fieldset>}
                    {moreOpen && notice}
                    <PopoverClose className={buttonVariants()} data-hit-axis="y">完成</PopoverClose>
                </PopoverContent>
            </Popover>
            {!moreOpen && notice}
        </div>
    );
}
