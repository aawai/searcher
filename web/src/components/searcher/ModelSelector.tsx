import { ChevronDown } from "lucide-react";
import { ChromeIcon } from "../ui/retro-pixel-icons.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "../ui/dropdown-menu.tsx";

export interface ModelOption {
    id: string;
    label: string;
    provider: string;
}

export function ModelSelector(
    { models, selected, onChange, align = "start" }: {
        models: ModelOption[];
        selected: string | null;
        onChange: (id: string) => void;
        align?: "start" | "center" | "end";
    },
) {
    const current = models.find((model) => model.id === selected);
    if (!models.length) {
        return <span className="model-pill" role="status">未配置模型</span>;
    }
    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                className="model-pill model-trigger"
                data-ask-action="model"
                aria-label="选择 AI 模型"
                title={current?.label ?? "选择模型"}
            >
                <span className="model-pill-label">
                    {current?.label ?? "选择模型"}
                </span>
                <ChromeIcon
                    name="chevron-down"
                    fallback={ChevronDown}
                    size="1em"
                    className="icon-sm"
                />
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align={align}
                sideOffset={9}
                className="max-h-[360px] overflow-y-auto"
                aria-label="可用模型"
            >
                <DropdownMenuRadioGroup
                    aria-label="可用模型"
                    value={selected ?? ""}
                    onValueChange={onChange}
                >
                    {models.map((model) => (
                        <DropdownMenuRadioItem
                            key={model.id}
                            value={model.id}
                            closeOnClick
                        >
                            <span className="flex-1 min-w-0 truncate">
                                {model.label}
                            </span>
                            <span className="shrink-0 text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                                {model.provider}
                            </span>
                        </DropdownMenuRadioItem>
                    ))}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
