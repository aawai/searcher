import { useContext, useEffect, useRef } from "react";
import { searchContext } from "../documents/document-locate.ts";
import { OpenWorkbench } from "./workbench.ts";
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
    Terminal,
    Trash2,
} from "lucide-react";
import { type EngineId, SEARCH_ENGINES } from "@shared/engines.ts";
import { EngineIcon } from "../../components/searcher/EngineSelector.tsx";
import { WebAppGlyph } from "../../components/searcher/WebAppIcon.tsx";
import { THEME_ICONS } from "../../components/searcher/theme-icons.ts";
import {
    type AnyRetroPixelIconName,
    ChromeIcon,
} from "../../components/ui/retro-pixel-icons.tsx";
import {
    formatShortcut,
    type SearchQuickCommand,
    SHORTCUTS,
} from "../shortcuts/shortcut-catalog.ts";
import {
    type OmniboxAction,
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
    copiedSnippet?: { id: string; status: "copied" | "failed" } | null;
}

const COMMAND_ID_ICONS: Record<
    string,
    readonly [AnyRetroPixelIconName, typeof Settings]
> = {
    wallpaper: ["image", Image],
    trash: ["trash", Trash2],
    shortcuts: ["keyboard", Keyboard],
};

const THEME_PIXEL_ICONS: Record<string, AnyRetroPixelIconName> = {
    light: "sun",
    dark: "moon",
    system: "monitor",
    "high-contrast-light": "contrast",
    "high-contrast-dark": "contrast",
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
    const [pixelName, Icon]: readonly [AnyRetroPixelIconName, typeof Settings] =
        target.type === "mode"
            ? ["sparkles", Sparkles]
            : target.type === "theme"
              ? [
                    THEME_PIXEL_ICONS[target.theme] ?? "contrast",
                    THEME_ICONS[target.theme],
                ]
              : target.type === "library"
                ? ["notes", NotebookPen]
                : target.type === "apps"
                  ? ["apps", AppWindow]
                  : (COMMAND_ID_ICONS[command.id] ?? ["settings", Settings]);
    return (
        <ChromeIcon
            name={pixelName}
            fallback={Icon}
            size="1em"
            className={className}
            aria-hidden={ariaHidden}
        />
    );
}

const SIMPLE_ITEM_ICONS = {
    calculator: ["calculator", Calculator],
    snippet: ["terminal", Terminal],
    ai: ["sparkles", Sparkles],
    document: ["file-text", FileText],
    folder: ["folder", Folder],
    history: ["clock", History],
    online: ["search", Search],
} as const;

function ItemIcon({ item }: { item: OmniboxItem }) {
    if (item.kind === "app") {
        return (
            <WebAppGlyph
                app={item.app}
                className="suggestion-app-icon shrink-0"
            />
        );
    }
    if (item.kind === "command") {
        return (
            <QuickCommandIcon
                command={item.command}
                className="icon-md suggestion-icon shrink-0 text-[var(--muted)]"
            />
        );
    }
    const [pixelName, Icon] = SIMPLE_ITEM_ICONS[item.kind];
    return (
        <ChromeIcon
            name={pixelName}
            fallback={Icon}
            size="1em"
            className="icon-md suggestion-icon shrink-0 text-[var(--muted)]"
        />
    );
}

function itemLabel(item: OmniboxItem): string {
    switch (item.kind) {
        case "calculator":
            return `= ${item.result.formatted}`;
        case "snippet":
            return item.document.displayTitle;
        case "ai":
            return item.query;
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
            return item.command.action;
    }
}

function itemBadge(item: OmniboxItem, engine: EngineId): string | null {
    switch (item.kind) {
        case "calculator":
        case "snippet":
            return null;
        case "ai":
            return formatShortcut(SHORTCUTS.searchAskAi.binding);
        case "document":
            return item.document.isHomeFixed ? "已固定" : null;
        case "folder":
            return null;
        case "app":
            return (
                item.app.url.replace(/^https?:\/\//, "").replace(/\/$/, "") ||
                null
            );
        case "history":
            return null;
        case "online":
            return item.engine && item.engine !== engine
                ? (SEARCH_ENGINES.find((entry) => entry.id === item.engine)
                      ?.label ?? item.engine)
                : null;
        case "command":
            return null;
    }
}

function suggestionLabel(label: string, query: string) {
    if (!query) return label;
    return splitSuggestionLabel(label, query).map((segment, i) => (
        <span
            key={i}
            className={
                segment.kind === "plain"
                    ? undefined
                    : segment.kind === "completion"
                      ? "suggestion-completion font-[var(--font-title-weight)]"
                      : "suggestion-match"
            }
        >
            {segment.text}
        </span>
    ));
}

const actionLabels: Record<OmniboxAction["type"], string> = {
    "copy-calculation": "复制",
    "copy-snippet": "复制",
    "open-document": "打开",
    "open-folder": "打开",
    "open-app": "打开",
    "ask-ai": "提问",
    command: "执行",
    fill: "填入",
    search: "搜索",
};

export function KeyboardAction({ label }: { label: string }) {
    return (
        <span className="keyboard-action" aria-hidden="true">
            <kbd>↵</kbd> {label}
        </span>
    );
}

/** Grouped options: one flat option sequence for aria-activedescendant. */
export function OmniboxListbox({
    id,
    view,
    keyboardAction,
    onSelect,
    onHover,
}: {
    id: string;
    view: OmniboxListboxView;
    keyboardAction?: OmniboxAction["type"];
    onSelect?: (item: OmniboxItem) => void;
    onHover?: (item: OmniboxItem) => void;
}) {
    const openWorkbench = useContext(OpenWorkbench);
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
                            data-omnibox-group={group.id}
                            aria-labelledby={`${id}-group-${group.id}`}
                        />
                    )}
                >
                    <AutocompleteGroupLabel
                        id={`${id}-group-${group.id}`}
                        className="suggestion-group-label px-[var(--space-3)] py-[var(--space-1)] text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]"
                    >
                        {group.label}
                        {openWorkbench &&
                            (group.id === "ai" || group.id === "commands") && (
                                <button
                                    type="button"
                                    data-ask-action="home-workbench"
                                    className="ml-3 inline-flex min-h-11 items-center gap-1 cursor-pointer text-[var(--accent)] hover:underline"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        const item = group.items[0];
                                        openWorkbench(
                                            item?.kind === "ai"
                                                ? item.query
                                                : view.matchingQuery,
                                        );
                                    }}
                                >
                                    <Sparkles size="1em" aria-hidden="true" />{" "}
                                    AI 工作台
                                </button>
                            )}
                    </AutocompleteGroupLabel>
                    {group.items.map((item) => {
                        const key = omniboxItemKey(item);
                        const optionIndex = index++;
                        const selected = key === view.selection?.key;
                        const badge = itemBadge(item, view.engine);
                        const calcStatus =
                            item.kind === "calculator" &&
                            view.copiedCalculation?.expression ===
                                item.result.expression
                                ? view.copiedCalculation.status
                                : null;
                        const snippetStatus =
                            item.kind === "snippet" &&
                            view.copiedSnippet?.id === item.document.id
                                ? view.copiedSnippet.status
                                : null;
                        return (
                            <AutocompleteItem
                                key={key}
                                id={`${id}-${optionIndex}`}
                                value={key}
                                data-omnibox-kind={item.kind}
                                data-highlight-source={
                                    selected
                                        ? view.selection?.source
                                        : undefined
                                }
                                className={`suggestion-item w-full min-h-[var(--control-height)] flex items-center justify-between gap-[var(--space-3)] px-[var(--space-3)] rounded-[var(--shape-suggestions-inner-radius)] text-[var(--foreground)] text-left text-[length:var(--font-body-size)] cursor-pointer${
                                    item.kind === "snippet" ||
                                    item.kind === "calculator"
                                        ? " py-[var(--space-1-5)]"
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
                                <div className="suggestion-item-main items-center min-w-0 flex-1">
                                    <ItemIcon item={item} />
                                    {item.kind === "calculator" ? (
                                        <span className="suggestion-calc-main inline-flex flex-wrap items-baseline gap-x-[var(--space-2)] min-w-0 flex-1">
                                            <span className="suggestion-calc-value font-mono tabular-nums text-[length:var(--font-search-input-size)] font-semibold text-[var(--accent)] [overflow-wrap:anywhere]">
                                                = {item.result.formatted}
                                            </span>
                                            <span className="suggestion-calc-expr font-mono tabular-nums text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] truncate">
                                                {item.result.expression}
                                            </span>
                                        </span>
                                    ) : item.kind === "snippet" ? (
                                        <span className="suggestion-snippet-main flex flex-col gap-0.5 min-w-0 flex-1">
                                            <span className="flex items-center gap-[var(--space-1-5)] min-w-0">
                                                <span className="font-medium truncate min-w-0">
                                                    {splitSuggestionLabel(
                                                        item.document
                                                            .displayTitle,
                                                        view.matchingQuery,
                                                    ).map((segment, i) => (
                                                        <span
                                                            key={i}
                                                            className={
                                                                segment.kind ===
                                                                "match"
                                                                    ? "font-semibold text-[var(--accent)]"
                                                                    : undefined
                                                            }
                                                        >
                                                            {segment.text}
                                                        </span>
                                                    ))}
                                                </span>
                                                {item.lang && (
                                                    <span className="shrink-0 rounded-[var(--radius-sm)] bg-[color-mix(in_oklab,var(--foreground)_6%,transparent)] px-1.5 py-[1px] font-mono text-[11px] leading-tight text-[var(--muted)] lowercase">
                                                        {item.lang}
                                                    </span>
                                                )}
                                            </span>
                                            <code className="font-mono text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] truncate min-w-0">
                                                {splitSuggestionLabel(
                                                    item.preview,
                                                    view.matchingQuery,
                                                ).map((segment, i) => (
                                                    <span
                                                        key={i}
                                                        className={
                                                            segment.kind ===
                                                            "match"
                                                                ? "font-semibold text-[var(--foreground)]"
                                                                : undefined
                                                        }
                                                    >
                                                        {segment.text}
                                                    </span>
                                                ))}
                                            </code>
                                        </span>
                                    ) : item.kind === "document" &&
                                      item.document.match ? (
                                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                            <span className="truncate">
                                                {suggestionLabel(
                                                    item.document.displayTitle,
                                                    view.matchingQuery,
                                                )}
                                            </span>
                                            <span className="truncate text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                                                {searchContext(item.document)}
                                            </span>
                                        </span>
                                    ) : (
                                        <span className="suggestion-text truncate">
                                            {item.kind === "ai" ||
                                            item.kind === "command"
                                                ? itemLabel(item)
                                                : suggestionLabel(
                                                      itemLabel(item),
                                                      view.matchingQuery,
                                                  )}
                                        </span>
                                    )}
                                </div>
                                {item.kind === "calculator" ? (
                                    <span
                                        className={`suggestion-badge suggestion-calc-badge inline-flex items-center gap-[var(--space-1)] shrink-0 max-w-[140px] truncate text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]${
                                            calcStatus === "copied"
                                                ? " is-copied"
                                                : calcStatus === "failed"
                                                  ? " is-failed"
                                                  : ""
                                        }`}
                                    >
                                        {calcStatus === "copied" ? (
                                            <>
                                                <ChromeIcon
                                                    name="check"
                                                    fallback={Check}
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                                已复制
                                            </>
                                        ) : calcStatus === "failed" ? (
                                            "复制失败"
                                        ) : (
                                            <>
                                                <ChromeIcon
                                                    name="copy"
                                                    fallback={Copy}
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                                复制
                                            </>
                                        )}
                                    </span>
                                ) : item.kind === "snippet" ? (
                                    <span
                                        className={`suggestion-badge suggestion-calc-badge inline-flex items-center gap-[var(--space-1)] shrink-0 max-w-[140px] truncate text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]${
                                            snippetStatus === "copied"
                                                ? " is-copied"
                                                : snippetStatus === "failed"
                                                  ? " is-failed"
                                                  : ""
                                        }`}
                                    >
                                        {snippetStatus === "copied" ? (
                                            <>
                                                <ChromeIcon
                                                    name="check"
                                                    fallback={Check}
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                                已复制
                                            </>
                                        ) : snippetStatus === "failed" ? (
                                            "复制失败"
                                        ) : (
                                            <>
                                                <span className="copy-return">
                                                    ↵{" "}
                                                </span>
                                                复制
                                            </>
                                        )}
                                    </span>
                                ) : item.kind === "command" ? (
                                    <span className="command-prefix">
                                        {view.matchingQuery === "/"
                                            ? item.command.prefix
                                            : suggestionLabel(
                                                  item.command.prefix,
                                                  view.matchingQuery,
                                              )}
                                    </span>
                                ) : item.kind === "ai" ? (
                                    <kbd className="command-key">{badge}</kbd>
                                ) : (
                                    badge && (
                                        <span className="suggestion-badge shrink-0 max-w-[140px] truncate text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                                            {badge}
                                        </span>
                                    )
                                )}
                                {selected &&
                                    view.selection?.source === "keyboard" &&
                                    keyboardAction &&
                                    !calcStatus &&
                                    !snippetStatus && (
                                        <KeyboardAction
                                            label={actionLabels[keyboardAction]}
                                        />
                                    )}
                            </AutocompleteItem>
                        );
                    })}
                </AutocompleteGroup>
            ))}
        </AutocompleteList>
    );
}
