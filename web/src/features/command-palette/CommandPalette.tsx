import {
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
    AppWindow,
    Calculator,
    Check,
    FileText,
    Home,
    Image,
    Keyboard,
    MessageSquare,
    NotebookPen,
    Search,
    Settings,
    Sparkles,
    Trash2,
} from "lucide-react";
import type { PersonalSearchDto } from "@shared/personal-search.ts";
import { routes } from "../../app/routes.ts";
import { useAppState } from "../../app/state.tsx";
import { EngineIcon } from "../../components/searcher/EngineSelector.tsx";
import { THEME_ICONS } from "../../components/searcher/theme-icons.ts";
import { WebAppGlyph } from "../../components/searcher/WebAppIcon.tsx";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { api, ApiError } from "../../lib/api.ts";
import type { AiConversationDto, AiModelDto } from "../ask/types.ts";
import {
    formatShortcut,
    isEditableShortcutTarget,
    matchesShortcut,
    type SearchQuickCommand,
    SHORTCUTS,
} from "../shortcuts/shortcut-catalog.ts";
import { useWindowManager } from "../windowing/window-context.tsx";
import {
    buildCommandPaletteGroups,
    type CommandPaletteItem,
    flattenPaletteGroups,
    movePaletteSelection,
    paletteItemId,
    type PaletteWindowTarget,
    resolvePaletteSelection,
} from "./command-palette-model.ts";
import "./command-palette.css";

const PERSONAL_SEARCH_DEBOUNCE_MS = 120;
const COPIED_CLOSE_DELAY_MS = 550;

export interface CommandPaletteProps {
    aiModels: readonly AiModelDto[];
}

function isImeComposing(
    event: Pick<KeyboardEvent, "isComposing" | "keyCode">,
): boolean {
    return Boolean(event.isComposing || event.keyCode === 229);
}

function resolveUsableFocusTarget(
    element: HTMLElement | null,
): HTMLElement | false {
    if (
        element &&
        element.isConnected &&
        element.getClientRects().length > 0 &&
        !element.closest("[inert], [data-background-layer]")
    ) {
        return element;
    }
    return false;
}

function WindowTargetIcon({ windowId }: { windowId: PaletteWindowTarget }) {
    switch (windowId) {
        case "home":
            return <Home size="1em" className="icon-md" aria-hidden="true" />;
        case "apps":
            return (
                <AppWindow size="1em" className="icon-md" aria-hidden="true" />
            );
        case "notes":
            return (
                <NotebookPen
                    size="1em"
                    className="icon-md"
                    aria-hidden="true"
                />
            );
        case "ai":
            return (
                <Sparkles size="1em" className="icon-md" aria-hidden="true" />
            );
        case "settings":
            return (
                <Settings size="1em" className="icon-md" aria-hidden="true" />
            );
        case "trash":
            return <Trash2 size="1em" className="icon-md" aria-hidden="true" />;
    }
}

function CommandEntryIcon({ command }: { command: SearchQuickCommand }) {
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
    return <Icon size="1em" className="icon-md" aria-hidden="true" />;
}

function PaletteItemIcon({ item }: { item: CommandPaletteItem }) {
    switch (item.kind) {
        case "calculator":
            return (
                <Calculator size="1em" className="icon-md" aria-hidden="true" />
            );
        case "document":
            return (
                <FileText size="1em" className="icon-md" aria-hidden="true" />
            );
        case "app":
            return (
                <WebAppGlyph
                    app={item.app}
                    className="command-palette-app-icon"
                />
            );
        case "conversation":
            return (
                <MessageSquare
                    size="1em"
                    className="icon-md"
                    aria-hidden="true"
                />
            );
        case "window":
            return <WindowTargetIcon windowId={item.windowId} />;
        case "command":
            return <CommandEntryIcon command={item.command} />;
    }
}

export function CommandPalette({ aiModels }: CommandPaletteProps) {
    const navigate = useNavigate();
    const location = useLocation();
    const windowManager = useWindowManager();
    const { user, appearance, setAppearance } = useAppState();
    const signedIn = Boolean(user);
    const aiAvailable = signedIn && aiModels.length > 0;

    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [personal, setPersonal] = useState<PersonalSearchDto | null>(null);
    const [personalDenied, setPersonalDenied] = useState(false);
    const [conversations, setConversations] = useState<
        readonly AiConversationDto[]
    >([]);
    const [loadingPersonal, setLoadingPersonal] = useState(false);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [selectionSource, setSelectionSource] = useState<
        "keyboard" | "pointer"
    >("keyboard");
    const [copiedValue, setCopiedValue] = useState<string | null>(null);

    const inputRef = useRef<HTMLInputElement | null>(null);
    const previousFocusRef = useRef<HTMLElement | null>(null);
    const restoreFocusOnCloseRef = useRef(true);
    const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const listboxId = useId();
    const optionIdPrefix = useId();

    const clearCopiedTimer = useCallback(() => {
        if (copiedTimerRef.current !== null) {
            clearTimeout(copiedTimerRef.current);
            copiedTimerRef.current = null;
        }
    }, []);

    const closePalette = useCallback((restoreFocus = true) => {
        clearCopiedTimer();
        restoreFocusOnCloseRef.current = restoreFocus;
        setOpen(false);
    }, [clearCopiedTimer]);

    const openPalette = useCallback(() => {
        clearCopiedTimer();
        previousFocusRef.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        restoreFocusOnCloseRef.current = true;
        setQuery("");
        setPersonal(null);
        setCopiedValue(null);
        setSelectedId(null);
        setSelectionSource("keyboard");
        setOpen(true);
    }, [clearCopiedTimer]);

    // Global Mod+K listener on document.body (bubbles after React tree listeners
    // like DocumentEditor, before document listeners like SearcherSearchInput).
    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (isImeComposing(event)) return;
            if (!matchesShortcut(event, SHORTCUTS.commandPalette.binding)) {
                return;
            }
            if (open) {
                event.preventDefault();
                closePalette(true);
                return;
            }
            if (isEditableShortcutTarget(event.target)) return;
            event.preventDefault();
            openPalette();
        };
        document.body.addEventListener("keydown", handleKeyDown);
        return () => {
            document.body.removeEventListener("keydown", handleKeyDown);
        };
    }, [open, openPalette, closePalette]);

    // Reset account-scoped state on sign-out / account switch.
    useEffect(() => {
        setPersonal(null);
        setPersonalDenied(false);
        setConversations([]);
    }, [user?.id]);

    // Cleanup pending close timer on unmount.
    useEffect(() => clearCopiedTimer, [clearCopiedTimer]);

    // Fetch recent AI conversations when palette opens (signed-in only).
    useEffect(() => {
        if (!open || !signedIn) return;
        const controller = new AbortController();
        api<AiConversationDto[]>("/api/ai/conversations", {
            signal: controller.signal,
        }).then((list) => {
            if (!controller.signal.aborted) {
                setConversations(Array.isArray(list) ? list : []);
            }
        }).catch(() => {
            if (!controller.signal.aborted) {
                setConversations([]);
            }
        });
        return () => controller.abort();
    }, [open, signedIn, user?.id]);

    // Debounced personal search for documents and apps (signed-in only).
    useEffect(() => {
        const trimmed = query.trim();
        if (!open || !signedIn || personalDenied || !trimmed) {
            setPersonal(null);
            setLoadingPersonal(false);
            return;
        }
        const controller = new AbortController();
        setLoadingPersonal(true);
        const timer = setTimeout(() => {
            api<PersonalSearchDto>(
                `/api/search/personal?${new URLSearchParams({ q: trimmed })}`,
                { signal: controller.signal },
            ).then((result) => {
                if (controller.signal.aborted) return;
                setPersonal(result);
                setPersonalDenied(false);
                setLoadingPersonal(false);
            }).catch((cause) => {
                if (controller.signal.aborted) return;
                if (cause instanceof ApiError && cause.code === 401) {
                    setPersonalDenied(true);
                }
                setPersonal(null);
                setLoadingPersonal(false);
            });
        }, PERSONAL_SEARCH_DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [open, signedIn, personalDenied, query]);

    const isHomeActive = location.pathname === routes.home &&
        (!windowManager || windowManager.activeId === null);

    const groups = useMemo(
        () =>
            buildCommandPaletteGroups({
                query,
                signedIn: signedIn && !personalDenied,
                aiAvailable,
                documents: personal?.documents ?? [],
                apps: personal?.apps ?? [],
                conversations,
                windows: windowManager?.windows,
                activeWindowId: windowManager?.activeId ?? null,
                isHomeActive,
            }),
        [
            query,
            signedIn,
            personalDenied,
            aiAvailable,
            personal,
            conversations,
            windowManager?.windows,
            windowManager?.activeId,
            isHomeActive,
        ],
    );

    const flatItems = useMemo(() => flattenPaletteGroups(groups), [groups]);

    const activeItemId = useMemo(
        () => resolvePaletteSelection(flatItems, selectedId),
        [flatItems, selectedId],
    );

    const activeItem = useMemo(
        () =>
            activeItemId
                ? flatItems.find((item) =>
                    paletteItemId(item) === activeItemId
                ) ?? null
                : null,
        [flatItems, activeItemId],
    );

    const optionDomId = useCallback(
        (id: string) => `${optionIdPrefix}-${encodeURIComponent(id)}`,
        [optionIdPrefix],
    );

    useEffect(() => {
        if (!open || !activeItemId || selectionSource !== "keyboard") return;
        document.getElementById(optionDomId(activeItemId))?.scrollIntoView({
            block: "nearest",
        });
    }, [open, activeItemId, selectionSource, optionDomId]);

    const executeWindowTarget = useCallback((target: PaletteWindowTarget) => {
        closePalette(false);
        if (target === "home") {
            if (windowManager) {
                windowManager.showDesktop();
            } else {
                navigate(routes.home, { viewTransition: true });
            }
            return;
        }
        if (windowManager) {
            windowManager.activate(target);
            return;
        }
        if (target === "settings") {
            navigate(routes.settings(), { viewTransition: true });
        } else if (target === "ai") {
            navigate(routes.ask, { viewTransition: true });
        } else if (target === "trash") {
            navigate(routes.trash, { viewTransition: true });
        } else if (target === "notes") {
            navigate("/?view=notes");
        } else if (target === "apps") {
            navigate("/?view=apps");
        }
    }, [closePalette, navigate, windowManager]);

    const executeCommand = useCallback((command: SearchQuickCommand) => {
        const { target } = command;
        switch (target.type) {
            case "theme":
                void setAppearance({ theme: target.theme });
                closePalette(true);
                return;
            case "route":
                closePalette(false);
                navigate(target.to, { viewTransition: true });
                return;
            case "library":
                executeWindowTarget("notes");
                return;
            case "apps":
                executeWindowTarget("apps");
                return;
            case "mode":
                executeWindowTarget("ai");
                return;
            case "engine":
                void setAppearance({ engine: target.engine });
                executeWindowTarget("home");
                return;
        }
    }, [closePalette, executeWindowTarget, navigate, setAppearance]);

    const executeItem = useCallback((item: CommandPaletteItem) => {
        switch (item.kind) {
            case "calculator": {
                const value = item.result.formatted;
                clearCopiedTimer();
                if (typeof navigator !== "undefined" && navigator.clipboard) {
                    void navigator.clipboard.writeText(value).catch(() => {});
                }
                setCopiedValue(value);
                copiedTimerRef.current = setTimeout(() => {
                    copiedTimerRef.current = null;
                    closePalette(true);
                }, COPIED_CLOSE_DELAY_MS);
                return;
            }
            case "document":
                closePalette(false);
                navigate(routes.home, {
                    state: { openDocumentId: item.document.id },
                });
                return;
            case "app": {
                const urlStr = /^https?:\/\//i.test(item.app.url)
                    ? item.app.url
                    : `https://${item.app.url}`;
                try {
                    const url = new URL(urlStr);
                    if (
                        url.protocol !== "http:" && url.protocol !== "https:"
                    ) {
                        return;
                    }
                    const openMode = (item.app.openMode ?? "global") ===
                            "global"
                        ? appearance.target
                        : item.app.openMode === "new_tab"
                        ? "new_tab"
                        : "current";
                    closePalette(true);
                    if (openMode === "new_tab") {
                        globalThis.open(
                            url.href,
                            "_blank",
                            "noopener,noreferrer",
                        );
                    } else {
                        globalThis.location.assign(url.href);
                    }
                } catch {
                    // Ignore malformed URLs safely.
                }
                return;
            }
            case "conversation":
                closePalette(false);
                navigate(routes.askConversation(item.conversation.id), {
                    viewTransition: true,
                });
                return;
            case "window":
                executeWindowTarget(item.windowId);
                return;
            case "command":
                executeCommand(item.command);
                return;
        }
    }, [
        appearance.target,
        clearCopiedTimer,
        closePalette,
        executeCommand,
        executeWindowTarget,
        navigate,
    ]);

    const handleInputKeyDown = (
        event: React.KeyboardEvent<HTMLInputElement>,
    ) => {
        if (isImeComposing(event.nativeEvent)) {
            if (event.key === "Escape") {
                event.stopPropagation();
            }
            return;
        }
        if (event.key === "ArrowDown") {
            event.preventDefault();
            setSelectionSource("keyboard");
            setSelectedId(
                movePaletteSelection(flatItems, activeItemId, "next"),
            );
            return;
        }
        if (event.key === "ArrowUp") {
            event.preventDefault();
            setSelectionSource("keyboard");
            setSelectedId(
                movePaletteSelection(flatItems, activeItemId, "prev"),
            );
            return;
        }
        if (event.key === "Enter") {
            if (!activeItem) return;
            event.preventDefault();
            executeItem(activeItem);
        }
    };

    const shortcutLabel = formatShortcut(SHORTCUTS.commandPalette.binding);

    return (
        <Dialog
            open={open}
            onOpenChange={(nextOpen) => {
                if (!nextOpen) {
                    clearCopiedTimer();
                    setOpen(false);
                }
            }}
        >
            <DialogContent
                placement="top"
                scrollable
                className="command-palette-panel"
                initialFocus={inputRef}
                finalFocus={() =>
                    restoreFocusOnCloseRef.current
                        ? resolveUsableFocusTarget(previousFocusRef.current)
                        : false}
                aria-label="全局快速启动器"
            >
                <DialogTitle className="sr-only">全局快速启动器</DialogTitle>
                <DialogDescription className="sr-only">
                    搜索笔记、应用、最近 AI
                    对话、切换工作区窗口、执行快捷命令或计算算术表达式
                </DialogDescription>

                <div className="command-palette-header">
                    <Search
                        size="1em"
                        className="icon-md command-palette-search-icon"
                        aria-hidden="true"
                    />
                    <input
                        ref={inputRef}
                        type="text"
                        role="combobox"
                        aria-expanded={open}
                        aria-controls={listboxId}
                        aria-autocomplete="list"
                        aria-activedescendant={activeItemId
                            ? optionDomId(activeItemId)
                            : undefined}
                        aria-label="搜索笔记、应用、对话、命令或输入算式"
                        className="command-palette-input"
                        placeholder={signedIn
                            ? "搜索笔记、应用、AI 对话、命令或输入算式…"
                            : "搜索窗口、快捷命令或输入算式…"}
                        value={query}
                        onChange={(event) => {
                            clearCopiedTimer();
                            setCopiedValue(null);
                            setQuery(event.target.value);
                            setSelectionSource("keyboard");
                        }}
                        onKeyDown={handleInputKeyDown}
                    />
                    <kbd className="command-palette-kbd" aria-hidden="true">
                        {shortcutLabel}
                    </kbd>
                </div>

                <div
                    id={listboxId}
                    role="listbox"
                    aria-label="快速启动结果"
                    className="command-palette-body"
                >
                    {groups.length === 0
                        ? (
                            <div className="command-palette-empty">
                                {loadingPersonal ? "正在搜索…" : "未找到匹配项"}
                            </div>
                        )
                        : groups.map((group) => (
                            <div
                                key={group.id}
                                role="group"
                                aria-label={group.label}
                                className="command-palette-group"
                            >
                                <div
                                    className="command-palette-group-label"
                                    aria-hidden="true"
                                >
                                    {group.label}
                                </div>
                                {group.items.map((item) => {
                                    const id = paletteItemId(item);
                                    const selected = id === activeItemId;
                                    return (
                                        <div
                                            key={id}
                                            id={optionDomId(id)}
                                            role="option"
                                            aria-selected={selected}
                                            data-selection-source={selected
                                                ? selectionSource
                                                : undefined}
                                            className="command-palette-option"
                                            onPointerMove={() => {
                                                if (
                                                    selectedId !== id ||
                                                    selectionSource !==
                                                        "pointer"
                                                ) {
                                                    setSelectionSource(
                                                        "pointer",
                                                    );
                                                    setSelectedId(id);
                                                }
                                            }}
                                            onMouseDown={(event) => {
                                                event.preventDefault();
                                            }}
                                            onClick={() => executeItem(item)}
                                        >
                                            <span className="command-palette-option-icon">
                                                <PaletteItemIcon item={item} />
                                            </span>
                                            <PaletteItemContent
                                                item={item}
                                                copiedValue={copiedValue}
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                        ))}
                </div>

                <div className="command-palette-footer">
                    <div className="command-palette-hints" aria-hidden="true">
                        <span className="command-palette-hint">
                            <kbd className="command-palette-kbd">↑↓</kbd>
                            <span>选择</span>
                        </span>
                        <span className="command-palette-hint">
                            <kbd className="command-palette-kbd">↵</kbd>
                            <span>执行</span>
                        </span>
                        <span className="command-palette-hint">
                            <kbd className="command-palette-kbd">Esc</kbd>
                            <span>关闭</span>
                        </span>
                    </div>
                    <span className="sr-only" role="status" aria-live="polite">
                        {copiedValue
                            ? `已复制计算结果：${copiedValue}`
                            : `共 ${flatItems.length} 项结果`}
                    </span>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function PaletteItemContent({
    item,
    copiedValue,
}: {
    item: CommandPaletteItem;
    copiedValue: string | null;
}) {
    switch (item.kind) {
        case "calculator": {
            const copied = copiedValue === item.result.formatted;
            return (
                <>
                    <span className="command-palette-option-main">
                        <span className="command-palette-calc-value">
                            = {item.result.formatted}
                        </span>
                        <span className="command-palette-option-subtitle">
                            {item.result.expression}
                        </span>
                    </span>
                    <span
                        className={copied
                            ? "command-palette-badge command-palette-badge--copied"
                            : "command-palette-badge"}
                    >
                        {copied
                            ? (
                                <>
                                    <Check
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />{" "}
                                    已复制
                                </>
                            )
                            : "回车复制"}
                    </span>
                </>
            );
        }
        case "document":
            return (
                <>
                    <span className="command-palette-option-main">
                        <span className="command-palette-option-title">
                            {item.document.displayTitle}
                        </span>
                        {item.document.snippet && (
                            <span className="command-palette-option-subtitle">
                                {item.document.snippet}
                            </span>
                        )}
                    </span>
                    {item.document.notebookName && (
                        <span className="command-palette-badge">
                            {item.document.notebookName}
                        </span>
                    )}
                </>
            );
        case "app":
            return (
                <>
                    <span className="command-palette-option-main">
                        <span className="command-palette-option-title">
                            {item.app.name}
                        </span>
                        <span className="command-palette-option-subtitle">
                            {item.app.url.replace(/^https?:\/\//i, "").replace(
                                /\/$/,
                                "",
                            )}
                        </span>
                    </span>
                    <span className="command-palette-badge">应用</span>
                </>
            );
        case "conversation":
            return (
                <>
                    <span className="command-palette-option-main">
                        <span className="command-palette-option-title">
                            {item.conversation.title || "未命名对话"}
                        </span>
                    </span>
                    <span className="command-palette-badge">AI 对话</span>
                </>
            );
        case "window":
            return (
                <>
                    <span className="command-palette-option-main">
                        <span className="command-palette-option-title">
                            {item.label}
                        </span>
                    </span>
                    {item.statusLabel && (
                        <span className="command-palette-badge">
                            {item.statusLabel}
                        </span>
                    )}
                </>
            );
        case "command":
            return (
                <>
                    <span className="command-palette-option-main">
                        <span className="command-palette-option-title">
                            {item.command.action}
                        </span>
                    </span>
                    <kbd className="command-palette-kbd">
                        {item.command.prefix}
                    </kbd>
                </>
            );
    }
}
