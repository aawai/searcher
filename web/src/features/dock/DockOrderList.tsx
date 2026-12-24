import {
    Home,
    LayoutGrid,
    NotebookPen,
    PanelBottom,
    PanelLeft,
    PanelRight,
    PanelTop,
    Settings,
    Sparkles,
    Trash2,
} from "lucide-react";
import type { DockEdge, DockSystemId } from "@shared/dock.ts";
import type { RetroPixelIconName } from "../../components/ui/retro-pixel-icons.tsx";

export const DOCK_EDGE_OPTIONS: ReadonlyArray<{
    edge: DockEdge;
    label: string;
    icon: typeof PanelBottom;
}> = [
    { edge: "bottom", label: "底部", icon: PanelBottom },
    { edge: "top", label: "顶部", icon: PanelTop },
    { edge: "left", label: "左侧", icon: PanelLeft },
    { edge: "right", label: "右侧", icon: PanelRight },
];

export const DOCK_SYSTEM_ITEMS: Record<
    DockSystemId,
    {
        label: string;
        icon: typeof Home;
        pixelIcon: RetroPixelIconName;
    }
> = {
    home: { label: "首页", icon: Home, pixelIcon: "home" },
    apps: { label: "应用", icon: LayoutGrid, pixelIcon: "apps" },
    notes: { label: "文档", icon: NotebookPen, pixelIcon: "notes" },
    ai: { label: "AI", icon: Sparkles, pixelIcon: "sparkles" },
    settings: { label: "设置", icon: Settings, pixelIcon: "settings" },
    trash: { label: "回收站", icon: Trash2, pixelIcon: "trash" },
};

export function moveDockItem<T>(
    items: readonly T[],
    index: number,
    delta: -1 | 1,
): T[] | null {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= items.length) {
        return null;
    }
    const copy = [...items];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIndex, 0, moved);
    return copy;
}
