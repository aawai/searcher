import { useEffect, useRef } from "react";
import {
    AutocompleteGroup,
    AutocompleteGroupLabel,
    AutocompleteItem,
    AutocompleteList,
} from "@ui-sdk/react/autocomplete";
import {
    AppWindow,
    Calculator,
    Check,
    Copy,
    FileText,
    Folder,
    History,
    Image,
    Keyboard,
    NotebookPen,
    Search,
    Settings,
    Sparkles,
    Trash2,
} from "lucide-react";
import { type EngineId, SEARCH_ENGINES } from "@shared/engines.ts";
import { EngineIcon } from "../../components/searcher/EngineSelector.tsx";
import { WebAppGlyph } from "../../components/searcher/WebAppIcon.tsx";
import { THEME_ICONS } from "../../components/searcher/theme-icons.ts";
import {
    formatShortcut,
    type SearchQuickCommand,
    SHORTCUTS,
} from "../shortcuts/shortcut-catalog.ts";
import {
    type OmniboxGroup,
    type OmniboxItem,
    omniboxItemKey,
} from "./omnibox-model.ts";
import { splitSuggestionLabel } from "./split-label.ts";

/** Which input moved the highlight: only keyboard highlights draw a focus ring. */
export interface OmniboxSelection {
    key: string;
    source: "keyboard" | "pointer";
}

export interface OmniboxCopiedCalculation {
    expression: string;
    status: "copied" | "failed";
}

export interface OmniboxListboxView {
    groups: readonly OmniboxGroup[];
    selection: OmniboxSelection | null;
    matchingQuery: string;
    onlineUnavailable: boolean;
    engine: EngineId;
    copiedCalculation?: OmniboxCopiedCalculation | null;
}

const COMMAND_ID_ICONS: Record<string, typeof Settings> = {
    wallpaper: Image,
    trash: Trash2,
    shortcuts: Keyboard,
};

export function QuickCommandIcon({
    command,
    className,
    ariaHidden,
}: {
    command: SearchQuickCommand;
    className: string;
    ariaHidden?: boolean;
}) {
    const { target } = command;
    if (target.type === "engine") {
        return <EngineIcon id={target.engine} className="icon-md" />;
    }
    const Icon = target.type === "mode"
        ? Sparkles
        : target.type === "theme"
        ? THEME_ICONS[target.theme]
        : target.type === "library"
        ? NotebookPen
        : target.type === "apps"
        ? AppWindow
        : COMMAND_ID_ICONS[command.id] ?? Settings;
    return <Icon size="1em" className={className} aria-hidden={ariaHidden} />;
}

const SIMPLE_ITEM_ICONS = {
    calculator: Calculator,
    ai: Sparkles,
    document: FileText,
    folder: Folder,
    history: History,
    online: Search,
} as const;

function ItemIcon({ item }: { item: OmniboxItem }) {
    if (item.kind === "app") {
        return <WebAppGlyph app={item.app} className="suggestion-app-icon" />;
    }
    if (item.kind === "command") {
        return (
            <QuickCommandIcon
                command={item.command}
                className="icon-md suggestion-icon"
            />
        );
    }
    const Icon = SIMPLE_ITEM_ICONS[item.kind];
    return <Icon size="1em" className="icon-md suggestion-icon" />;
}

function itemLabel(item: OmniboxItem): string {
    switch (item.kind) {
        case "calculator":
            return `= ${item.result.formatted}`;
        case "ai":
            return `问 AI：${item.query}`;
        case "document":
            return item.document.displayTitle;
        case "folder":
            return item.folder.name;
        case "app":
            return item.app.name;
        case "history":
        case "online":
            return item.text;
        case "command":
            return `${item.command.prefix} · ${item.command.action}`;
    }
}

const COMMAND_BADGES: Record<SearchQuickCommand["target"]["type"], string> = {
    engine: "搜索引擎",
    mode: "AI",
    theme: "主题",
    library: "前往",
    apps: "前往",
    route: "前往",
};

function itemBadge(item: OmniboxItem, engine: EngineId): string | null {
    switch (item.kind) {
        case "calculator":
            return null;
        case "ai":
            return formatShortcut(SHORTCUTS.searchAskAi.binding);
        case "document":
            return item.document.isHomeFixed ? "已固定" : null;
        case "folder":
            return "文件夹";
        case "app":
            return item.app.url.replace(/^https?:\/\//, "").replace(
                /\/$/,
                "",
            ) || "网站";
        case "history":
            return "历史";
        case "online":
            return item.engine && item.engine !== engine
                ? (SEARCH_ENGINES.find((entry) => entry.id === item.engine)
                    ?.label ?? item.engine)
                : null;
        case "command":
            return COMMAND_BADGES[item.command.target.type];
    }
}

/** Grouped options: one flat option sequence for aria-activedescendant. */
export function OmniboxListbox(
    { id, view, onSelect, onHover }: {
        id: string;
        view: OmniboxListboxView;
        onSelect?: (item: OmniboxItem) => void;
        onHover?: (item: OmniboxItem) => void;
    },
) {
    const pressedKeyRef = useRef<string | null>(null);
    useEffect(() => {
        const clearPressed = () => {
            pressedKeyRef.current = null;
        };
        document.addEventListener("pointerdown", clearPressed, {
            capture: true,
        });
        document.addEventListener("pointercancel", clearPressed, {
            capture: true,
        });
        return () => {
            document.removeEventListener("pointerdown", clearPressed, {
                capture: true,
            });
            document.removeEventListener("pointercancel", clearPressed, {
                capture: true,
            });
        };
    }, []);
    let index = 0;
    return (
        <AutocompleteList
            id={id}
            render={(props) => (
                <div
                    {...props}
                    aria-label="搜索建议"
                    aria-labelledby={undefined}
                />
            )}
        >
            {view.groups.map((group) => (
                <AutocompleteGroup
                    key={group.id}
                    className="suggestion-group"
                    render={(props) => (
                        <div
                            {...props}
                            aria-labelledby={`${id}-group-${group.id}`}
                        />
                    )}
                >
                    <AutocompleteGroupLabel
                        id={`${id}-group-${group.id}`}
                        className="suggestion-group-label"
                    >
                        {group.label}
                    </AutocompleteGroupLabel>
                    {group.items.map((item) => {
                        const key = omniboxItemKey(item);
                        const optionIndex = index++;
                        const selected = key === view.selection?.key;
                        const badge = itemBadge(item, view.engine);
                        const calcStatus = item.kind === "calculator" &&
                                view.copiedCalculation?.expression ===
                                    item.result.expression
                            ? view.copiedCalculation.status
                            : null;
                        return (
                            <AutocompleteItem
                                key={key}
                                id={`${id}-${optionIndex}`}
                                value={key}
                                data-highlight-source={selected
                                    ? view.selection?.source
                                    : undefined}
                                className={`suggestion-item${
                                    item.kind === "calculator"
                                        ? " suggestion-item--calculator"
                                        : ""
                                }${selected ? " active" : ""}`}
                                onPointerDown={(event) => {
                                    event.preventDefault();
                                    pressedKeyRef.current = key;
                                }}
                                onClick={(event) => {
                                    const fromKeyboardOrAt = event.detail === 0;
                                    const matchedPress =
                                        pressedKeyRef.current === key;
                                    pressedKeyRef.current = null;
                                    if (!fromKeyboardOrAt && !matchedPress) {
                                        return;
                                    }
                                    onSelect?.(item);
                                }}
                                onMouseMove={() => {
                                    if (
                                        !selected ||
                                        view.selection?.source !== "pointer"
                                    ) {
                                        onHover?.(item);
                                    }
                                }}
                            >
                                <div className="suggestion-item-main">
                                    <ItemIcon item={item} />
                                    {item.kind === "calculator"
                                        ? (
                                            <span className="suggestion-calc-main">
                                                <span className="suggestion-calc-value">
                                                    = {item.result.formatted}
                                                </span>
                                                <span className="suggestion-calc-expr">
                                                    {item.result.expression}
                                                </span>
                                            </span>
                                        )
                                        : (
                                            <span className="suggestion-text">
                                                {item.kind === "ai"
                                                    ? itemLabel(item)
                                                    : splitSuggestionLabel(
                                                        itemLabel(item),
                                                        view.matchingQuery,
                                                    ).map((segment, i) => (
                                                        <span
                                                            key={i}
                                                            className={segment
                                                                    .kind ===
                                                                    "plain"
                                                                ? undefined
                                                                : `suggestion-${segment.kind}`}
                                                        >
                                                            {segment.text}
                                                        </span>
                                                    ))}
                                            </span>
                                        )}
                                </div>
                                {item.kind === "calculator"
                                    ? (
                                        <span
                                            className={`suggestion-badge suggestion-calc-badge${
                                                calcStatus === "copied"
                                                    ? " is-copied"
                                                    : calcStatus === "failed"
                                                    ? " is-failed"
                                                    : ""
                                            }`}
                                        >
                                            {calcStatus === "copied"
                                                ? (
                                                    <>
                                                        <Check
                                                            size="1em"
                                                            className="icon-sm"
                                                            aria-hidden="true"
                                                        />
                                                        已复制
                                                    </>
                                                )
                                                : calcStatus === "failed"
                                                ? "复制失败"
                                                : (
                                                    <>
                                                        <Copy
                                                            size="1em"
                                                            className="icon-sm"
                                                            aria-hidden="true"
                                                        />
                                                        复制
                                                    </>
                                                )}
                                        </span>
                                    )
                                    : badge && (
                                        <span className="suggestion-badge">
                                            {badge}
                                        </span>
                                    )}
                            </AutocompleteItem>
                        );
                    })}
                </AutocompleteGroup>
            ))}
        </AutocompleteList>
    );
}
