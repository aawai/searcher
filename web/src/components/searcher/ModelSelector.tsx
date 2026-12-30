import { ChevronDown } from "lucide-react";
import { ChromeIcon } from "../ui/retro-pixel-icons.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";

export interface ModelOption {
    id: string;
    label: string;
    provider: string;
    capabilities?: string;
    unavailable?: string;
}

export function ModelSelector({
    models, selected, onChange, align = "start", source, automatic, onAutomatic, onManage, disabled,
}: {
    models: ModelOption[];
    selected: string | null;
    onChange: (id: string) => void;
    align?: "start" | "center" | "end";
    source?: string;
    automatic?: boolean;
    onAutomatic?: () => void;
    onManage?: () => void;
    disabled?: boolean;
}) {
    const current = models.find((model) => model.id === selected);
    if (!models.length && !onManage) {
        return <span className="model-pill" role="status">未配置模型</span>;
    }
    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                disabled={disabled}
                className="model-pill model-trigger"
                data-ask-action="model"
                aria-label="选择 AI 模型"
                title={[source, current?.provider, current?.label].filter(Boolean).join(" · ") || "选择模型"}
            >
                <span className="model-pill-label">
                    {current?.label ?? "选择模型"}
                </span>
                <ChromeIcon name="chevron-down" fallback={ChevronDown} size="1em" className="icon-sm" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align={align}
                sideOffset={9}
                className="ask-model-menu"
                aria-label="可用模型"
            >
                {source && <DropdownMenuLabel>{source}</DropdownMenuLabel>}
                {onManage && <DropdownMenuItem data-ask-action="manage-models" onClick={onManage}>
                    管理模型
                </DropdownMenuItem>}
                {onAutomatic && !automatic && <DropdownMenuItem data-ask-action="auto-model" onClick={onAutomatic}>
                    恢复自动
                </DropdownMenuItem>}
                {(onManage || onAutomatic) && !!models.length && <DropdownMenuSeparator />}
                <DropdownMenuRadioGroup
                    aria-label="固定此对话的模型"
                    value={automatic ? "" : selected ?? ""}
                    onValueChange={onChange}
                >
                    {models.map((model) => (
                        <DropdownMenuRadioItem key={model.id} value={model.id} closeOnClick>
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5 whitespace-normal break-words">
                                <span>{model.label}{automatic && selected === model.id && " · 当前"}</span>
                                <span className="text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                                    {[model.provider, model.capabilities, model.unavailable].filter(Boolean).join(" · ")}
                                </span>
                            </span>
                        </DropdownMenuRadioItem>
                    ))}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
