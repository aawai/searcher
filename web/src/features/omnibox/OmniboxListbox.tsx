import {
    AutocompleteGroup,
    AutocompleteGroupLabel,
    AutocompleteItem,
    AutocompleteList,
} from "@ui-sdk/react/autocomplete";
import {
    AppWindow,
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

export interface OmniboxListboxView {
    groups: readonly OmniboxGroup[];
    selection: OmniboxSelection | null;
    matchingQuery: string;
    onlineUnavailable: boolean;
    engine: EngineId;
}

function CommandIcon({ command }: { command: SearchQuickCommand }) {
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
        : command.id === "wallpaper"
        ? Image
        : command.id === "trash"
        ? Trash2
        : command.id === "shortcuts"
        ? Keyboard
        : Settings;
    return <Icon size="1em" className="icon-md suggestion-icon" />;
}

function ItemIcon({ item }: { item: OmniboxItem }) {
    switch (item.kind) {
        case "ai":
            return <Sparkles size="1em" className="icon-md suggestion-icon" />;
        case "document":
            return <FileText size="1em" className="icon-md suggestion-icon" />;
        case "folder":
            return <Folder size="1em" className="icon-md suggestion-icon" />;
        case "app":
            return (
                <WebAppGlyph app={item.app} className="suggestion-app-icon" />
            );
        case "history":
            return <History size="1em" className="icon-md suggestion-icon" />;
        case "online":
            return <Search size="1em" className="icon-md suggestion-icon" />;
        case "command":
            return <CommandIcon command={item.command} />;
    }
}

function itemLabel(item: OmniboxItem): string {
    switch (item.kind) {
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

function itemBadge(item: OmniboxItem, engine: EngineId): string | null {
    switch (item.kind) {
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
            ) ||
                "网站";
        case "history":
            return "历史";
        case "online":
            return item.engine && item.engine !== engine
                ? (SEARCH_ENGINES.find((entry) => entry.id === item.engine)
                    ?.label ?? item.engine)
                : null;
        case "command":
            switch (item.command.target.type) {
                case "engine":
                    return "搜索引擎";
                case "mode":
                    return "AI";
                case "theme":
                    return "主题";
                case "library":
                case "apps":
                case "route":
                    return "前往";
            }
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
                        return (
                            <AutocompleteItem
                                key={key}
                                id={`${id}-${optionIndex}`}
                                value={key}
                                data-highlight-source={selected
                                    ? view.selection?.source
                                    : undefined}
                                className={`suggestion-item${
                                    selected ? " active" : ""
                                }`}
                                onPointerDown={(event) =>
                                    event.preventDefault()}
                                onClick={() => onSelect?.(item)}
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
                                    <span className="suggestion-text">
                                        {item.kind === "ai"
                                            ? itemLabel(item)
                                            : splitSuggestionLabel(
                                                itemLabel(item),
                                                view.matchingQuery,
                                            ).map((segment, i) => (
                                                <span
                                                    key={i}
                                                    className={segment.kind ===
                                                            "plain"
                                                        ? undefined
                                                        : `suggestion-${segment.kind}`}
                                                >
                                                    {segment.text}
                                                </span>
                                            ))}
                                    </span>
                                </div>
                                {badge && (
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
