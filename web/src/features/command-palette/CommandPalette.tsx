import {
    type MutableRefObject,
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandGroupLabel,
    CommandInput,
    CommandItem,
    CommandList,
} from "@ui-sdk/react/command";
import { useLocation, useNavigate } from "react-router-dom";
import {
    AppWindow,
    Calculator,
    Check,
    FileText,
    Home,
    MessageSquare,
    NotebookPen,
    Search,
    Settings,
    Sparkles,
    Terminal,
    Trash2,
} from "lucide-react";
import { locateSearchResult, searchContext } from "../documents/document-locate.ts";
import { usePersonalSearch } from "../omnibox/usePersonalSearch.ts";
import { routes } from "../../app/routes.ts";
import WorkbenchDialog from "../ask/WorkbenchActions.tsx";
import { Button } from "../../components/ui/button.tsx";
import { useAppState } from "../../app/state.tsx";
import { runThemeIrisTransition } from "../../design-system/theme-transition.ts";
import { WebAppGlyph } from "../../components/searcher/WebAppIcon.tsx";
import {
    type AnyRetroPixelIconName,
    ChromeIcon,
} from "../../components/ui/retro-pixel-icons.tsx";
import {
    KeyboardAction,
    QuickCommandIcon,
} from "../omnibox/OmniboxListbox.tsx";
import { splitSuggestionLabel } from "../omnibox/split-label.ts";
import { copyTextToClipboard } from "../../lib/clipboard.ts";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { api } from "../../lib/api.ts";
import type { AiConversationDto, AiModelDto } from "../ask/types.ts";
import { type SearchQuickCommand } from "../shortcuts/shortcut-catalog.ts";
import {
    useWindowManager,
    type WindowId,
} from "../windowing/window-context.tsx";
import { rectFromElement } from "../windowing/window-motion.ts";
import {
    buildCommandPaletteGroups,
    type CommandPaletteItem,
    flattenPaletteGroups,
    paletteItemId,
    type PaletteWindowTarget,
    resolvePaletteSelection,
} from "./command-palette-model.ts";
import "./command-palette.css";

const COPIED_CLOSE_DELAY_MS = 550;
const STANDALONE_ROUTE_RE =
    /^\/(?:admin|login|register|share|account)(?:[/?#]|$)/;

/** Standalone full-page routes use View Transitions; window routes do not. */
export function shouldUseViewTransition(to: string): boolean {
    return STANDALONE_ROUTE_RE.test(to);
}

export interface CommandPaletteProps {
    aiModels: readonly AiModelDto[];
    open: boolean;
    restoreFocusOnClose: boolean;
    onOpenChange: (nextOpen: boolean, restoreFocus?: boolean) => void;
    previousFocusRef: MutableRefObject<HTMLElement | null>;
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

const WINDOW_TARGET_ICONS = {
    home: ["home", Home],
    apps: ["apps", AppWindow],
    notes: ["notes", NotebookPen],
    ai: ["sparkles", Sparkles],
    settings: ["settings", Settings],
    trash: ["trash", Trash2],
} as const satisfies Record<
    PaletteWindowTarget,
    readonly [AnyRetroPixelIconName, typeof Home]
>;

const SIMPLE_PALETTE_ICONS = {
    calculator: ["calculator", Calculator],
    snippet: ["terminal", Terminal],
    document: ["file-text", FileText],
    conversation: ["message-square", MessageSquare],
} as const;

function PaletteItemIcon({ item }: { item: CommandPaletteItem }) {
    if (item.kind === "app") {
        return (
            <WebAppGlyph
                app={item.app}
                variant="command"
                className="command-palette-app-icon"
            />
        );
    }
    if (item.kind === "command") {
        return (
            <QuickCommandIcon
                command={item.command}
                className="icon-md"
                ariaHidden
            />
        );
    }
    const [pixelName, Icon] =
        item.kind === "window"
            ? WINDOW_TARGET_ICONS[item.windowId]
            : SIMPLE_PALETTE_ICONS[item.kind];
    return (
        <ChromeIcon
            name={pixelName}
            fallback={Icon}
            size="1em"
            className="icon-md"
            aria-hidden="true"
        />
    );
}

export function CommandPalette(props: CommandPaletteProps) {
    const { authSession } = useAppState();
    return <SessionPalette key={authSession.generation} {...props} />;
}

function SessionPalette({
    aiModels,
    open,
    restoreFocusOnClose,
    onOpenChange,
    previousFocusRef,
}: CommandPaletteProps) {
    const navigate = useNavigate();
    const location = useLocation();
    const windowManager = useWindowManager();
    const { user, authSession, aiHandoff, appearance, setAppearance } =
        useAppState();
    const signedIn = Boolean(user);
    const aiAvailable = !!aiHandoff && aiModels.length > 0;

    const [query, setQuery] = useState("");
    const [workbench, setWorkbench] = useState(false);
    const { personal, personalDenied, loadingPersonal } = usePersonalSearch(
        open && signedIn ? query : "",
    );
    const [conversations, setConversations] = useState<
        readonly AiConversationDto[]
    >([]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [selectionSource, setSelectionSource] = useState<
        "keyboard" | "pointer"
    >("keyboard");
    const [copiedValue, setCopiedValue] = useState<string | null>(null);
    const [failedId, setFailedId] = useState<string | null>(null);
    const [composing, setComposing] = useState(false);
    const copyRequest = useRef(0);
    const vivid = appearance.visualStyle === "vivid";
    const inputRef = useRef<HTMLInputElement | null>(null);
    const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const wasOpenRef = useRef(open);
    const resume = useRef<{ query: string; id: string; scroll: number } | null>(null);
    const listboxId = useId();
    const optionIdPrefix = useId();

    const clearCopiedTimer = useCallback(() => {
        copyRequest.current++;
        if (copiedTimerRef.current !== null) {
            clearTimeout(copiedTimerRef.current);
            copiedTimerRef.current = null;
        }
    }, []);

    const closePalette = useCallback(
        (restoreFocus = true) => {
            resume.current = null;
            clearCopiedTimer();
            onOpenChange(false, restoreFocus);
        },
        [clearCopiedTimer, onOpenChange],
    );

    // Reset transient query/selection state each time the palette reopens.
    useEffect(() => {
        if (open && !wasOpenRef.current) {
            clearCopiedTimer();
            setFailedId(null);
            setComposing(false);
            setQuery(resume.current?.query ?? "");
            setCopiedValue(null);
            setSelectedId(resume.current?.id ?? null);
            setSelectionSource("keyboard");
        }
        if (!open) {
            resume.current = null;
            setWorkbench(false);
            setQuery("");
            setConversations([]);
        }
        wasOpenRef.current = open;
    }, [open, clearCopiedTimer]);

    // Cleanup pending close timer on unmount.
    useEffect(() => clearCopiedTimer, [clearCopiedTimer]);

    // Fetch recent AI conversations when palette opens (signed-in only).
    useEffect(() => {
        if (!open || !signedIn || !authSession.userId || personalDenied) return;
        const controller = new AbortController();
        api<AiConversationDto[]>("/api/ai/conversations", {
            signal: controller.signal,
            expectedUserId: authSession.userId,
        })
            .then((list) => {
                if (!controller.signal.aborted && authSession.isCurrent()) {
                    setConversations(Array.isArray(list) ? list : []);
                }
            })
            .catch(() => {
                if (!controller.signal.aborted) {
                    setConversations([]);
                }
            });
        return () => controller.abort();
    }, [open, signedIn, authSession, personalDenied]);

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

    const navigating =
        vivid &&
        open &&
        activeItemId !== null &&
        selectionSource === "keyboard" &&
        !composing;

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

    useEffect(() => {
        const saved = resume.current;
        if (!open || !saved || personal?.query !== saved.query.trim()) return;
        inputRef.current?.focus({ preventScroll: true });
        const frame = requestAnimationFrame(() => {
            if (resume.current !== saved) return;
            resume.current = null;
            const list = document.getElementById(listboxId);
            if (list) list.scrollTop = saved.scroll;
        });
        return () => cancelAnimationFrame(frame);
    }, [open, personal, listboxId]);

    const recordPaletteOrigin = useCallback(
        (windowId: WindowId) => {
            if (!windowManager) return;
            const activeEl = activeItemId
                ? document.getElementById(optionDomId(activeItemId))
                : null;
            const panelEl = document.querySelector<HTMLElement>(
                ".command-palette-panel",
            );
            const rect = rectFromElement(activeEl) ?? rectFromElement(panelEl);
            if (rect) windowManager.recordOrigin(windowId, rect);
        },
        [activeItemId, optionDomId, windowManager],
    );

    const executeWindowTarget = useCallback(
        (target: PaletteWindowTarget) => {
            if (target !== "home") recordPaletteOrigin(target);
            closePalette(false);
            if (target === "home") {
                if (windowManager) windowManager.showDesktop();
                else navigate(routes.home);
                return;
            }
            if (windowManager) {
                windowManager.activate(target);
                return;
            }
            const fallback: Record<
                Exclude<PaletteWindowTarget, "home">,
                string
            > = {
                settings: routes.settings(),
                ai: routes.ask,
                trash: routes.trash,
                notes: "/?view=notes",
                apps: "/?view=apps",
            };
            navigate(fallback[target]);
        },
        [closePalette, navigate, recordPaletteOrigin, windowManager],
    );

    const executeCommand = useCallback(
        (command: SearchQuickCommand) => {
            const { target } = command;
            switch (target.type) {
                case "theme":
                    void runThemeIrisTransition(
                        null,
                        () => void setAppearance({ theme: target.theme }),
                    );
                    closePalette(true);
                    return;
                case "route":
                    closePalette(false);
                    navigate(
                        target.to,
                        shouldUseViewTransition(target.to)
                            ? { viewTransition: true }
                            : undefined,
                    );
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
        },
        [closePalette, executeWindowTarget, navigate, setAppearance],
    );

    const copyItem = useCallback(
        (id: string, value: string, successKey: string) => {
            clearCopiedTimer();
            const request = copyRequest.current;
            setFailedId(null);
            setCopiedValue(null);
            const complete = (ok: boolean) => {
                if (copyRequest.current !== request) return;
                if (!ok) {
                    setFailedId(id);
                    return;
                }
                setCopiedValue(successKey);
                copiedTimerRef.current = setTimeout(() => {
                    copiedTimerRef.current = null;
                    closePalette(true);
                }, COPIED_CLOSE_DELAY_MS);
            };
            const result = copyTextToClipboard(value);
            if (vivid) void result.then(complete);
            else complete(true);
        },
        [clearCopiedTimer, closePalette, vivid],
    );

    const executeItem = useCallback(
        (item: CommandPaletteItem, options?: { openDocument?: boolean }) => {
            if (!authSession.isCurrent()) return;
            switch (item.kind) {
                case "calculator": {
                    const value = item.result.formatted;
                    copyItem(paletteItemId(item), value, `calc:${value}`);
                    return;
                }
                case "snippet":
                case "document": {
                    const id = paletteItemId(item);
                    if (item.kind === "snippet" && !options?.openDocument) {
                        copyItem(id, item.command, id);
                        return;
                    }
                    if (!authSession.userId) return;
                    const scroll =
                        document.getElementById(listboxId)?.scrollTop ?? 0;
                    locateSearchResult(
                        authSession.userId,
                        item.document,
                        query.trim(),
                        "palette",
                        () => {
                            if (!authSession.isCurrent()) return;
                            resume.current = { query, id, scroll };
                            onOpenChange(true);
                        },
                    );
                    recordPaletteOrigin("notes");
                    closePalette(false);
                    navigate(routes.home, {
                        state: { openDocumentId: item.document.id },
                    });
                    return;
                }
                case "app": {
                    const urlStr = /^https?:\/\//i.test(item.app.url)
                        ? item.app.url
                        : `https://${item.app.url}`;
                    try {
                        const url = new URL(urlStr);
                        if (
                            url.protocol !== "http:" &&
                            url.protocol !== "https:"
                        ) {
                            return;
                        }
                        const openMode =
                            (item.app.openMode ?? "global") === "global"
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
                    recordPaletteOrigin("ai");
                    closePalette(false);
                    navigate(routes.askConversation(item.conversation.id));
                    return;
                case "window":
                    executeWindowTarget(item.windowId);
                    return;
                case "command":
                    executeCommand(item.command);
                    return;
            }
        },
        [
            appearance.target,
            authSession,
            query,
            listboxId,
            onOpenChange,
            copyItem,
            closePalette,
            executeCommand,
            executeWindowTarget,
            navigate,
            recordPaletteOrigin,
        ],
    );

    const handleInputKeyDown = (
        event: React.KeyboardEvent<HTMLInputElement>,
    ) => {
        if (isImeComposing(event.nativeEvent) && event.key === "Escape") {
            event.stopPropagation();
            return;
        }
        if (
            event.key === "Enter" &&
            event.shiftKey &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            !isImeComposing(event.nativeEvent)
        ) {
            const activeItem = flatItems.find(
                (item) => paletteItemId(item) === activeItemId,
            );
            if (activeItem?.kind === "snippet") {
                event.preventDefault();
                event.stopPropagation();
                executeItem(activeItem, { openDocument: true });
            }
        }
    };

    if (open && aiAvailable && workbench)
        return (
            <WorkbenchDialog
                draft={query}
                onClose={() => setWorkbench(false)}
                onApply={(value) => {
                    const state = aiHandoff?.offerDraft(value);
                    if (!state) return;
                    closePalette(false);
                    void navigate(routes.ask, { state });
                }}
            />
        );
    return (
        <Dialog
            open={open}
            onOpenChange={(nextOpen) => {
                if (!nextOpen) {
                    clearCopiedTimer();
                    onOpenChange(false, true);
                }
            }}
        >
            <DialogContent
                placement="top"
                scrollable
                backdropClassName="command-palette-backdrop"
                className="command-palette-panel flex flex-col"
                initialFocus={inputRef}
                finalFocus={
                    restoreFocusOnClose
                        ? () =>
                              resolveUsableFocusTarget(previousFocusRef.current)
                        : false
                }
                aria-label="全局快速启动器"
            >
                <DialogTitle className="sr-only">全局快速启动器</DialogTitle>
                <DialogDescription className="sr-only">
                    搜索文档、应用、最近 AI
                    对话、切换工作区窗口、执行快捷命令或计算算术表达式
                </DialogDescription>

                <Command
                    className="command-palette-command flex flex-col flex-1 min-h-0"
                    filter={false}
                    query={query}
                    onQueryChange={(nextQuery, details) => {
                        if (details.reason === "escape-key") {
                            details.cancel();
                            closePalette(true);
                            return;
                        }
                        clearCopiedTimer();
                        setCopiedValue(null);
                        setFailedId(null);
                        resume.current = null;
                        setQuery(nextQuery);
                        setSelectionSource("keyboard");
                    }}
                    value={activeItemId}
                    onValueChange={(nextValue, details) => {
                        setSelectedId(nextValue);
                        setSelectionSource(
                            details.source === "mouse" ? "pointer" : "keyboard",
                        );
                    }}
                    onAction={(value) => {
                        const target = flatItems.find(
                            (item) => paletteItemId(item) === value,
                        );
                        if (target) executeItem(target);
                    }}
                >
                    <div
                        className="command-palette-header flex items-center gap-3 px-4 py-3 shrink-0 border-b border-[var(--border-subtle)]"
                        data-navigating={navigating || undefined}
                    >
                        <ChromeIcon
                            name="search"
                            fallback={Search}
                            size="1em"
                            className="icon-md shrink-0 text-[var(--muted)]"
                            aria-hidden="true"
                        />
                        <CommandInput
                            ref={inputRef}
                            aria-label="搜索文档、应用、对话、命令或输入算式"
                            className="command-palette-input flex-1 min-w-0 border-0 bg-transparent text-[var(--foreground)] placeholder:text-[var(--muted)]"
                            placeholder={
                                signedIn
                                    ? "搜索文档、应用、命令或算式…"
                                    : "搜索窗口、命令或算式…"
                            }
                            onCompositionStart={() => setComposing(true)}
                            onCompositionEnd={() => setComposing(false)}
                            onBlur={() => setComposing(false)}
                            onKeyDown={handleInputKeyDown}
                        />
                        {aiAvailable && (
                            <Button
                                type="button"
                                variant="ghost"
                                className="shrink-0 min-h-11"
                                data-ask-action="palette-workbench"
                                onClick={() => {
                                    clearCopiedTimer();
                                    setCopiedValue(null);
                                    setWorkbench(true);
                                }}
                            >
                                <Sparkles size="1em" aria-hidden="true" /> AI
                                工作台
                            </Button>
                        )}
                    </div>

                    {groups.length === 0 && (
                        <CommandEmpty className="px-4 py-8 text-center text-[var(--muted)] text-[length:var(--font-body-size)]/[var(--font-body-line-height)]">
                            {loadingPersonal ? "搜索中…" : "无匹配项"}
                        </CommandEmpty>
                    )}

                    <CommandList
                        id={listboxId}
                        aria-label="快速启动结果"
                        className="command-palette-body flex-1 min-h-0 overflow-y-auto p-2"
                    >
                        {groups.map((group) => (
                            <CommandGroup
                                key={group.id}
                                className="command-palette-group"
                            >
                                <CommandGroupLabel className="command-palette-group-label px-3 py-1 font-medium">
                                    {group.label}
                                </CommandGroupLabel>
                                {group.items.map((item) => {
                                    const id = paletteItemId(item);
                                    const selected = id === activeItemId;
                                    const failed = id === failedId;
                                    return (
                                        <CommandItem
                                            key={id}
                                            id={optionDomId(id)}
                                            value={id}
                                            data-command-id={id}
                                            data-selection-source={
                                                selected
                                                    ? selectionSource
                                                    : undefined
                                            }
                                            className="command-palette-option relative flex items-center gap-3 w-full px-3 py-2 cursor-pointer select-none"
                                        >
                                            <span className="inline-flex items-center justify-center icon-lg shrink-0 text-[var(--muted)]">
                                                <PaletteItemIcon item={item} />
                                            </span>
                                            <PaletteItemContent
                                                item={item}
                                                failed={failed}
                                                keyboard={
                                                    navigating && selected
                                                }
                                                copiedValue={copiedValue}
                                                matchingQuery={query.trim()}
                                            />
                                        </CommandItem>
                                    );
                                })}
                            </CommandGroup>
                        ))}
                    </CommandList>
                </Command>

                <span className="sr-only" role="status" aria-live="polite">
                    {failedId
                        ? "复制失败"
                        : copiedValue
                          ? copiedValue.startsWith("snippet:")
                              ? "已复制片段命令"
                              : `已复制计算结果：${copiedValue.slice(
                                    "calc:".length,
                                )}`
                          : `共 ${flatItems.length} 项结果`}
                </span>
            </DialogContent>
        </Dialog>
    );
}

function CopyBadge({
    copied,
    failed,
    snippet,
}: {
    copied: boolean;
    failed: boolean;
    snippet?: boolean;
}) {
    if (failed)
        return (
            <span className="command-palette-badge is-failed">复制失败</span>
        );
    return copied ? (
        <span className="command-palette-badge command-palette-badge--copied inline-flex items-center gap-1 px-2 py-0.5 whitespace-nowrap shrink-0 rounded-full">
            <ChromeIcon
                name="check"
                fallback={Check}
                size="1em"
                className="icon-sm"
                aria-hidden="true"
            />
            已复制
        </span>
    ) : (
        <span className="command-palette-badge copy-hint px-2 py-0.5 whitespace-nowrap shrink-0 rounded-full">
            {snippet && <span className="copy-return">↵ </span>}复制
        </span>
    );
}

function PaletteItemContent({
    item,
    keyboard,
    failed,
    copiedValue,
    matchingQuery,
}: {
    item: CommandPaletteItem;
    keyboard: boolean;
    failed: boolean;
    copiedValue: string | null;
    matchingQuery: string;
}) {
    if (item.kind === "calculator") {
        const copied = copiedValue === `calc:${item.result.formatted}`;
        const feedback = failed || copied;
        return (
            <>
                <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                    <span className="command-palette-calc-value font-[family-name:var(--font-mono)] text-[length:var(--font-search-input-size)] font-semibold tabular-nums text-[var(--accent)]">
                        = {item.result.formatted}
                    </span>
                    <span className="command-palette-option-subtitle truncate">
                        {item.result.expression}
                    </span>
                </span>
                <CopyBadge copied={copied} failed={failed} />
                {keyboard && !feedback && <KeyboardAction label="复制" />}
            </>
        );
    }
    if (item.kind === "snippet") {
        const copied = copiedValue === paletteItemId(item);
        const feedback = failed || copied;
        return (
            <>
                <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                    <span className="flex items-center gap-2 min-w-0">
                        <span className="truncate font-medium">
                            {splitSuggestionLabel(
                                item.document.displayTitle,
                                matchingQuery,
                            ).map((seg, i) => (
                                <span
                                    key={i}
                                    className={
                                        seg.kind === "match"
                                            ? "command-palette-match font-semibold text-[var(--accent)]"
                                            : undefined
                                    }
                                >
                                    {seg.text}
                                </span>
                            ))}
                        </span>
                        {item.lang && (
                            <span className="command-palette-lang shrink-0 font-[family-name:var(--font-mono)] text-[var(--muted)]">
                                {item.lang}
                            </span>
                        )}
                    </span>
                    <code className="command-palette-option-subtitle command-palette-snippet-preview font-[family-name:var(--font-mono)] truncate">
                        {splitSuggestionLabel(item.preview, matchingQuery).map(
                            (seg, i) => (
                                <span
                                    key={i}
                                    className={
                                        seg.kind === "match"
                                            ? "command-palette-match font-semibold text-[var(--foreground)]"
                                            : undefined
                                    }
                                >
                                    {seg.text}
                                </span>
                            ),
                        )}
                    </code>
                </span>
                <CopyBadge copied={copied} failed={failed} snippet />
                {keyboard && !feedback && <KeyboardAction label="复制" />}
            </>
        );
    }
    const title =
        item.kind === "document"
            ? item.document.displayTitle
            : item.kind === "app"
              ? item.app.name
              : item.kind === "conversation"
                ? item.conversation.title || "未命名"
                : item.kind === "window"
                  ? item.label
                  : item.command.action;
    const subtitle =
        item.kind === "document"
            ? searchContext(item.document)
            : item.kind === "app"
              ? item.app.url.replace(/^https?:\/\//i, "").replace(/\/$/, "")
              : undefined;
    const badge =
        item.kind === "document"
            ? item.document.notebookName
            : item.kind === "window"
              ? item.statusLabel
              : null;
    return (
        <>
            <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                <span className="truncate font-medium">{title}</span>
                {subtitle && (
                    <span className="command-palette-option-subtitle truncate">
                        {subtitle}
                    </span>
                )}
            </span>
            {item.kind === "command" ? (
                <span className="command-prefix">{item.command.prefix}</span>
            ) : (
                badge && (
                    <span className="command-palette-badge px-2 py-0.5 whitespace-nowrap shrink-0 rounded-full">
                        {badge}
                    </span>
                )
            )}
            {keyboard && (
                <KeyboardAction
                    label={
                        item.kind === "command"
                            ? "执行"
                            : item.kind === "window"
                              ? "切换"
                              : "打开"
                    }
                />
            )}
        </>
    );
}

export default CommandPalette;
