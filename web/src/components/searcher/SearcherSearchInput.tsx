import {
    Autocomplete,
    AutocompleteContent,
    AutocompleteInput,
} from "@ui-sdk/react/autocomplete";
import { NotebookPen, Search } from "lucide-react";
import { EngineSelector } from "./EngineSelector.tsx";
import {
    type FormEvent,
    type KeyboardEvent as ReactKeyboardEvent,
    type RefObject,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { type EngineId } from "@shared/engines.ts";
import { Button } from "../ui/button.tsx";
import { ChromeIcon } from "../ui/retro-pixel-icons.tsx";
import { defaultPortalContainer } from "../ui/portal-container.ts";
import { usePresence } from "../ui/presence.ts";
import { useSmoothPanelHeight } from "../ui/use-smooth-height.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip.tsx";
import { copyTextToClipboard } from "../../lib/clipboard.ts";
import { emitQuickCaptureFeedback } from "./quick-capture-feedback.ts";
import { getLocal, setLocal } from "../../lib/local.ts";
import { useAppState } from "../../app/state.tsx";
import {
    isEditableShortcutTarget,
    matchesShortcut,
    type SearchQuickCommand,
    SHORTCUTS,
} from "../../features/shortcuts/shortcut-catalog.ts";
import { decideOmniboxKey } from "../../features/omnibox/omnibox-keys.ts";
import {
    buildOmniboxGroups,
    countOmniboxItems,
    defaultSubmitAction,
    flattenOmniboxGroups,
    itemAction,
    type OmniboxAction,
    type OmniboxApp,
    type OmniboxCaptureAction,
    type OmniboxFolder,
    omniboxItemKey,
    resolveOmniboxCaptureAction,
    resolveOmniboxQuery,
} from "../../features/omnibox/omnibox-model.ts";
import {
    type OmniboxCopiedCalculation,
    OmniboxListbox,
    type OmniboxListboxView,
    type OmniboxSelection,
} from "../../features/omnibox/OmniboxListbox.tsx";
import { locateSearchResult } from "../../features/documents/document-locate.ts";
import { useWindowManager } from "../../features/windowing/window-context.tsx";
import { useOmniboxSources } from "../../features/omnibox/useOmniboxSources.ts";

export type Reachability = Record<
    string,
    { ok: boolean; checkedAt: number; latency: number }
>;

const EMPTY_REACHABILITY: Reachability = {};
const EMPTY_APPS: OmniboxApp[] = [];
const EMPTY_FOLDERS: OmniboxFolder[] = [];
const SUGGESTIONS_MIN_MAX_HEIGHT = 120;
const SUGGESTIONS_MAX_HEIGHT = 360;
const DEFAULT_SUGGESTIONS_GAP = 8;
const DEFAULT_SUGGESTIONS_MARGIN = 16;

function computeSuggestionsMaxHeight(space: number, margin: number): number {
    const ceiling = Math.max(0, Math.floor(space));
    return Math.max(
        Math.min(SUGGESTIONS_MIN_MAX_HEIGHT, ceiling),
        Math.min(SUGGESTIONS_MAX_HEIGHT, Math.floor(space - margin)),
    );
}

export function SearcherSearchInput({
    engine,
    onEngineChange,
    onSubmit,
    onAskAi,
    reachability = EMPTY_REACHABILITY,
    onCheck,
    isChecking = false,
    disabled = false,
    active = true,
    signedIn = false,
    aiAvailable = false,
    webApps = EMPTY_APPS,
    webFolders = EMPTY_FOLDERS,
    onOpenApp,
    onOpenFolder,
    onOpenDocument,
    onCommand,
    onCapture,
    onAppend,
    inputRef,
}: {
    engine: EngineId;
    onEngineChange: (id: EngineId) => void;
    onSubmit: (
        query: string,
        newTab: boolean,
        override?: { engine?: EngineId },
    ) => void;
    /** 问 AI row, Alt+Enter and `/ai`: hands the question to the inline answer. */
    onAskAi?: (text: string) => void;
    reachability?: Reachability;
    onCheck?: () => void;
    isChecking?: boolean;
    disabled?: boolean;
    active?: boolean;
    /** Personal groups (我的, 应用) and account commands need a signed-in user. */
    signedIn?: boolean;
    /** An enabled model exists: shows 问 AI, Alt+Enter and /ai. */
    aiAvailable?: boolean;
    /** Library apps, used to give personal app results their icons. */
    webApps?: OmniboxApp[];
    webFolders?: OmniboxFolder[];
    onOpenApp?: (app: {
        name: string;
        url: string;
        openMode?: "current" | "new_tab" | "global" | null;
    }) => void;
    onOpenFolder?: (folderId: string) => void;
    onOpenDocument?: (documentId: string) => void;
    /** Runs a theme, route, workspace or apps command. */
    onCommand?: (command: SearchQuickCommand) => void;
    /** Shift+Enter quick capture; resolves true when the note was created. */
    onCapture?: (text: string, onSaved: () => void) => Promise<boolean>;
    onAppend?: (text: string, onSaved: () => void) => void;
    /** Lets the host return focus here, e.g. when the answer card closes. */
    inputRef?: RefObject<HTMLInputElement | null>;
}) {
    const { appearance, searchContinuation, user } = useAppState();
    const windowManager = useWindowManager();
    const [resume, setResume] = useState<{
        key: string;
        scroll: number;
        owner: string;
    } | null>(null);
    const restored = useRef(searchContinuation.current);
    const [query, setInput] = useState(() => restored.current?.query ?? "");
    const captureCompletion = useRef<{
        query: string;
        saved: () => void;
    } | null>(null);
    function setQuery(next: string) {
        // Suggestions and result navigation can replace the text without an input event.
        if (captureCompletion.current?.query !== next) captureCompletion.current = null;
        setInput(next);
    }
    const [focused, setFocused] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    const [selection, setSelection] = useState<OmniboxSelection | null>(null);
    const [copiedCalc, setCopiedCalc] = useState<
        (OmniboxCopiedCalculation & { formatted: string }) | null
    >(null);
    const [copiedSnippet, setCopiedSnippet] = useState<
        { id: string; status: "copied" | "failed" } | null
    >(null);
    const [captureSweepKey, setCaptureSweepKey] = useState(0);
    const listboxId = useId();
    const ownField = useRef<HTMLInputElement>(null);
    const field = inputRef ?? ownField;
    const frameRef = useRef<HTMLDivElement>(null);
    const suggestionsOuterRef = useRef<HTMLDivElement>(null);
    const suggestionsInnerRef = useRef<HTMLDivElement>(null);
    const [suggestionsLayout, setSuggestionsLayout] = useState<{
        side: "top" | "bottom";
        maxHeight: number;
    } | null>(null);
    const suggestionsMaxHeight = suggestionsLayout?.maxHeight ?? null;
    // IME 组合态：组合期间的方向键、Enter 属于输入法候选操作，不能驱动联想或提交。
    const composingRef = useRef(false);
    const [composing, setComposing] = useState(false);
    const capturingRef = useRef(false);
    const submittedQueryRef = useRef<string | null>(null);
    const pointerFocusUntilRef = useRef(0);
    const deferredOpenRafRef = useRef<number | null>(null);
    const copiedCalcTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
        null,
    );
    const copiedSnippetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
        null,
    );
    const captureSweepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
        null,
    );

    const copyRequest = useRef(0);
    function clearCopiedCalc() {
        copyRequest.current++;
        if (copiedCalcTimerRef.current !== null) {
            clearTimeout(copiedCalcTimerRef.current);
            copiedCalcTimerRef.current = null;
        }
        setCopiedCalc(null);
        if (copiedSnippetTimerRef.current !== null) {
            clearTimeout(copiedSnippetTimerRef.current);
            copiedSnippetTimerRef.current = null;
        }
        setCopiedSnippet(null);
    }

    function cancelDeferredOpen() {
        if (deferredOpenRafRef.current !== null) {
            cancelAnimationFrame(deferredOpenRafRef.current);
            deferredOpenRafRef.current = null;
        }
    }

    useEffect(() => () => {
        cancelDeferredOpen();
        copyRequest.current++;
        if (copiedCalcTimerRef.current !== null) {
            clearTimeout(copiedCalcTimerRef.current);
            copiedCalcTimerRef.current = null;
        }
        if (copiedSnippetTimerRef.current !== null) {
            clearTimeout(copiedSnippetTimerRef.current);
            copiedSnippetTimerRef.current = null;
        }
        if (captureSweepTimerRef.current !== null) {
            clearTimeout(captureSweepTimerRef.current);
            captureSweepTimerRef.current = null;
        }
    }, []);

    useLayoutEffect(() => {
        const snapshot = restored.current;
        if (!snapshot) return;
        restored.current = null;
        if (searchContinuation.current === snapshot) {
            searchContinuation.current = null;
        }
        if (snapshot.focused && active && field.current) {
            field.current.focus();
            if (
                snapshot.selectionStart !== null &&
                snapshot.selectionEnd !== null
            ) {
                field.current.setSelectionRange(
                    snapshot.selectionStart,
                    snapshot.selectionEnd,
                );
            }
        }
    }, [active, field, searchContinuation]);

    useEffect(() => {
        if (!signedIn || !active) return;
        const preserveSearch = () => {
            const input = field.current;
            if (!input) return;
            searchContinuation.current = {
                query: input.value,
                focused: document.activeElement === input,
                selectionStart: input.selectionStart,
                selectionEnd: input.selectionEnd,
            };
        };
        globalThis.addEventListener("searcher:auth-expired", preserveSearch);
        return () =>
            globalThis.removeEventListener(
                "searcher:auth-expired",
                preserveSearch,
            );
    }, [active, field, signedIn, searchContinuation]);

    const canAskAi = aiAvailable && signedIn && Boolean(onAskAi);
    const context = useMemo(
        () => ({ aiAvailable: canAskAi, signedIn }),
        [canAskAi, signedIn],
    );
    const resolved = useMemo(
        () =>
            resolveOmniboxQuery({
                raw: query,
                engine,
                context,
            }),
        [query, engine, context],
    );
    const sources = useOmniboxSources(resolved, { signedIn });
    const personalAllowed = signedIn && !sources.personalDenied;
    const groups = useMemo(
        () =>
            buildOmniboxGroups(resolved, {
                aiAvailable: canAskAi,
                personalAllowed,
                personal: sources.personal,
                folders: webFolders,
                libraryApps: webApps,
                history: sources.history,
                online: sources.online,
            }),
        [
            resolved,
            canAskAi,
            personalAllowed,
            sources,
            webFolders,
            webApps,
        ],
    );
    const captureAction = useMemo(
        () =>
            resolveOmniboxCaptureAction(resolved, {
                signedIn: personalAllowed,
                canCapture: Boolean(onCapture),
            }),
        [resolved, personalAllowed, onCapture],
    );
    const items = useMemo(() => flattenOmniboxGroups(groups), [groups]);
    const selectedKey = selection?.key ?? null;
    const selectedIndex = selectedKey === null
        ? -1
        : items.findIndex((item) => omniboxItemKey(item) === selectedKey);
    const onlineUnavailable = resolved.kind === "search" &&
        sources.onlineUnavailable;
    const isOpen = focused && !dismissed &&
        (items.length > 0 || onlineUnavailable || captureAction !== null);
    const suggestionPresence = usePresence<HTMLDivElement>(isOpen);
    useSmoothPanelHeight(suggestionsOuterRef, suggestionsInnerRef, {
        enabled: isOpen,
    });

    useLayoutEffect(() => {
        if (!suggestionPresence.mounted) {
            setSuggestionsLayout(null);
            return;
        }
        const frame = frameRef.current;
        if (!frame) return;

        let raf = 0;
        const measure = () => {
            const rootStyle = getComputedStyle(document.documentElement);
            const dockInsetBottom = Math.max(
                0,
                parseFloat(rootStyle.getPropertyValue("--dock-inset-bottom")) ||
                    0,
            );
            const margin =
                parseFloat(rootStyle.getPropertyValue("--space-4")) ||
                DEFAULT_SUGGESTIONS_MARGIN;
            const gap = parseFloat(rootStyle.getPropertyValue("--space-2")) ||
                DEFAULT_SUGGESTIONS_GAP;
            const vv = globalThis.visualViewport;
            const vvBottom = vv
                ? vv.offsetTop + vv.height
                : globalThis.innerHeight;
            // The dock is fixed to the layout viewport bottom, while visualViewport
            // tracks soft keyboards and pinch-zoom offsets; clamp to whichever edge
            // is higher so suggestions clear both without double-subtracting.
            const effectiveBottom = Math.min(
                vvBottom,
                globalThis.innerHeight - dockInsetBottom,
            );
            const box = frame.getBoundingClientRect();
            const below = effectiveBottom - box.bottom - gap;
            const effectiveTop = Math.max(
                vv?.offsetTop ?? 0,
                parseFloat(rootStyle.getPropertyValue("--dock-inset-top")) || 0,
            );
            // Leave a gap at the upper viewport edge as well as at the input.
            const above = box.top - effectiveTop - 2 * gap;
            const side = below < Math.min(above, SUGGESTIONS_MIN_MAX_HEIGHT)
                ? "top"
                : "bottom";
            const maxHeight = computeSuggestionsMaxHeight(
                side === "top" ? above : below,
                margin,
            );
            setSuggestionsLayout((prev) =>
                prev?.side === side && prev.maxHeight === maxHeight
                    ? prev
                    : { side, maxHeight }
            );
        };

        const schedule = () => {
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(measure);
        };

        measure();

        const vv = globalThis.visualViewport;
        globalThis.addEventListener("resize", schedule);
        globalThis.addEventListener("scroll", schedule, { passive: true });
        vv?.addEventListener("resize", schedule);
        vv?.addEventListener("scroll", schedule);

        const resizeObserver = typeof ResizeObserver !== "undefined"
            ? new ResizeObserver(schedule)
            : null;
        resizeObserver?.observe(frame);
        const hero = frame.closest<HTMLElement>(".hero");
        if (hero) {
            resizeObserver?.observe(hero, { box: "border-box" });
            hero.addEventListener("transitionend", schedule);
        }

        const mutationObserver = typeof MutationObserver !== "undefined"
            ? new MutationObserver(schedule)
            : null;
        mutationObserver?.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["style"],
        });

        return () => {
            cancelAnimationFrame(raf);
            globalThis.removeEventListener("resize", schedule);
            globalThis.removeEventListener("scroll", schedule);
            vv?.removeEventListener("resize", schedule);
            vv?.removeEventListener("scroll", schedule);
            resizeObserver?.disconnect();
            hero?.removeEventListener("transitionend", schedule);
            mutationObserver?.disconnect();
        };
    }, [
        suggestionPresence.mounted,
        isOpen,
        query,
        items,
        onlineUnavailable,
    ]);

    // A flip or a smaller viewport can clip the current row without changing its index.
    useLayoutEffect(() => {
        if (!isOpen || selectedIndex < 0) return;
        document.getElementById(`${listboxId}-${selectedIndex}`)
            ?.scrollIntoView({ block: "nearest" });
    }, [isOpen, selectedIndex, listboxId, suggestionsLayout]);

    useEffect(() => {
        if (!resume) return;
        if (resume.owner !== user?.id) {
            setResume(null);
            return;
        }
        if (!active) return;
        field.current?.focus({ preventScroll: true });
        setFocused(true);
        setDismissed(false);
        if (!sources.personal && !sources.settled) return;
        if (isOpen && !suggestionsLayout) return;
        setResume(null);
        setSelection({ key: resume.key, source: "keyboard" });
        requestAnimationFrame(() => {
            const panel = suggestionsOuterRef.current?.closest(
                ".search-suggestions",
            );
            if (panel) panel.scrollTop = resume.scroll;
        });
    }, [
        active,
        isOpen,
        suggestionsLayout,
        field,
        resume,
        user?.id,
        sources.personal,
        sources.settled,
    ]);

    // Global keyboard shortcut focus (/)
    useEffect(() => {
        if (!active) return;
        const focus = (event: KeyboardEvent) => {
            if (isEditableShortcutTarget(event.target)) return;
            if (matchesShortcut(event, SHORTCUTS.focusSearchSlash.binding)) {
                event.preventDefault();
                field.current?.focus();
            }
        };
        document.addEventListener("keydown", focus);
        return () => document.removeEventListener("keydown", focus);
    }, [active, field]);

    function saveToLocalHistory(term: string) {
        if (!term.trim()) return;
        getLocal<string[]>("search_history").then((prev = []) => {
            const next = [term.trim(), ...prev.filter((i) => i !== term.trim())]
                .slice(0, 50);
            return setLocal("search_history", next);
        }).catch(() => {
            // silent degradation
        });
    }

    function finish() {
        clearCopiedCalc();
        setDismissed(true);
        setSelection(null);
    }

    function run(action: OmniboxAction | null) {
        if (!action || disabled) return;
        if (action.type === "copy-calculation") {
            if (copiedCalcTimerRef.current !== null) {
                clearTimeout(copiedCalcTimerRef.current);
                copiedCalcTimerRef.current = null;
            }
            const { expression, formatted } = action.result;
            const request = ++copyRequest.current;
            void copyTextToClipboard(formatted).then((ok) => {
                if (request !== copyRequest.current) return;
                setCopiedCalc({
                    expression,
                    formatted,
                    status: ok ? "copied" : "failed",
                });
                copiedCalcTimerRef.current = setTimeout(() => {
                    copiedCalcTimerRef.current = null;
                    setCopiedCalc(null);
                }, 1600);
            });
            field.current?.focus();
            return;
        }
        if (action.type === "copy-snippet") {
            if (copiedSnippetTimerRef.current !== null) {
                clearTimeout(copiedSnippetTimerRef.current);
                copiedSnippetTimerRef.current = null;
            }
            const request = ++copyRequest.current;
            void copyTextToClipboard(action.command).then((ok) => {
                if (request !== copyRequest.current) return;
                setCopiedSnippet({
                    id: action.id,
                    status: ok ? "copied" : "failed",
                });
                copiedSnippetTimerRef.current = setTimeout(() => {
                    copiedSnippetTimerRef.current = null;
                    setCopiedSnippet(null);
                }, 1600);
            });
            field.current?.focus();
            return;
        }
        if (action.type === "fill") {
            clearCopiedCalc();
            submittedQueryRef.current = null;
            cancelDeferredOpen();
            setQuery(action.text);
            setDismissed(false);
            setSelection(null);
            field.current?.focus();
            return;
        }
        finish();
        switch (action.type) {
            case "search":
                submittedQueryRef.current = action.text.trim();
                if (action.engine) onEngineChange(action.engine);
                if (action.text !== query.trim()) setQuery(action.text);
                saveToLocalHistory(action.text);
                onSubmit(
                    action.text,
                    action.newTab,
                    action.engine ? { engine: action.engine } : undefined,
                );
                return;
            case "ask-ai":
                submittedQueryRef.current = null;
                saveToLocalHistory(action.text);
                onAskAi?.(action.text);
                return;
            case "open-document": {
                submittedQueryRef.current = null;
                const hit = sources.personal?.documents.find(
                    (doc) => doc.id === action.id,
                );
                if (user && hit && sources.personal && onOpenDocument) {
                    const scroll =
                        suggestionsOuterRef.current?.closest(
                            ".search-suggestions",
                        )?.scrollTop ?? 0;
                    const key =
                        (hit.kind === "snippet" && hit.primaryCommand
                            ? "snippet:"
                            : "document:") + action.id;
                    locateSearchResult(
                        user.id,
                        hit,
                        sources.personal.query,
                        "home",
                        () => {
                            setResume({ key, scroll, owner: user.id });
                            setQuery(query);
                            windowManager?.showDesktop();
                            setDismissed(false);
                        },
                    );
                }
                onOpenDocument?.(action.id);
                return;
            }
            case "open-folder":
                submittedQueryRef.current = null;
                onOpenFolder?.(action.id);
                return;
            case "open-app":
                submittedQueryRef.current = null;
                if (onOpenApp) onOpenApp(action.app);
                else {
                    globalThis.open(
                        action.app.url,
                        "_blank",
                        "noopener,noreferrer",
                    );
                }
                return;
            case "command":
                submittedQueryRef.current = null;
                setQuery("");
                onCommand?.(action.command);
                return;
        }
    }

    function submit(newTab: boolean) {
        const selected = selectedIndex >= 0 ? items[selectedIndex] : undefined;
        run(
            selected
                ? itemAction(selected, resolved, newTab)
                : defaultSubmitAction(query, newTab, canAskAi),
        );
    }

    function triggerCaptureFeedback() {
        if (captureSweepTimerRef.current !== null) {
            clearTimeout(captureSweepTimerRef.current);
        }
        setCaptureSweepKey((prev) => prev + 1);
        captureSweepTimerRef.current = setTimeout(() => {
            captureSweepTimerRef.current = null;
            setCaptureSweepKey(0);
        }, 360);
        emitQuickCaptureFeedback();
    }

    async function capture(append = false) {
        const text = query.trim();
        if (!onCapture || !text || capturingRef.current || disabled) return;
        const saved: () => void = captureCompletion.current?.saved ?? (() => {
            if (captureCompletion.current?.saved !== saved || field.current?.value !== query) return;
            submittedQueryRef.current = null;
            setQuery("");
            finish();
            triggerCaptureFeedback();
        });
        captureCompletion.current ??= { query, saved };
        if (append) return onAppend?.(text, saved);
        capturingRef.current = true;
        try {
            if (await onCapture(text, saved)) saved();
        } finally {
            capturingRef.current = false;
        }
    }

    const lastHighlightSourceRef = useRef<"keyboard" | "pointer">("keyboard");

    function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
        const native = event.nativeEvent;
        const onField = event.target === field.current;
        if (!onField && event.key !== "Escape") return;
        // Safari 的 compositionend 先于最后一次 keydown，此时 isComposing 已为
        // false，但 keyCode 仍是 229；两者都要识别为输入法按键。
        const action = decideOmniboxKey({
            key: event.key,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            composing: composingRef.current || native.isComposing ||
                native.keyCode === 229,
            open: isOpen,
            optionCount: items.length,
            aiAvailable: canAskAi,
            canCapture: signedIn && Boolean(onCapture),
            canAppend: signedIn && Boolean(onAppend && onCapture),
            hasText: query.trim().length > 0,
        });
        // Enter never reaches implicit form submission: every variant is decided here.
        if (event.key === "Enter") event.preventDefault();
        switch (action.type) {
            case "move":
                lastHighlightSourceRef.current = "keyboard";
                return;
            case "close":
                event.preventDefault();
                event.stopPropagation();
                finish();
                field.current?.focus();
                return;
            case "submit":
                submit(action.newTab);
                return;
            case "ask-ai":
                run({ type: "ask-ai", text: query.trim() });
                return;
            case "append":
                void capture(true);
                return;
            case "capture": {
                const selected = selectedIndex >= 0
                    ? items[selectedIndex]
                    : undefined;
                if (selected?.kind === "snippet") {
                    run({ type: "open-document", id: selected.document.id });
                    return;
                }
                void capture();
                return;
            }
            case "swallow":
            case "ignore":
                return;
        }
    }

    function handleSubmit(event: FormEvent) {
        event.preventDefault();
        if (composingRef.current) return;
        submit(false);
    }

    const keyboardItem = appearance.visualStyle === "vivid" && active &&
            isOpen && !disabled && !composing &&
            selection?.source === "keyboard" && selectedIndex >= 0
        ? items[selectedIndex]
        : undefined;
    const keyboardAction = keyboardItem
        ? itemAction(keyboardItem, resolved, false).type
        : undefined;
    const view: OmniboxListboxView & {
        captureAction: OmniboxCaptureAction | null;
    } = {
        groups,
        selection: selectedIndex >= 0 ? selection : null,
        matchingQuery: resolved.kind === "search"
            ? resolved.text
            : resolved.kind === "commands"
            ? query.trim()
            : "",
        onlineUnavailable,
        engine,
        copiedCalculation: copiedCalc,
        copiedSnippet,
        captureAction,
    };
    const lastView = useRef(view);
    useLayoutEffect(() => {
        if (isOpen) lastView.current = view;
    });
    const visible = isOpen ? view : lastView.current;
    const showCaptureKey = !composing && items[selectedIndex]?.kind !== "snippet";

    return (
        <div
            className="search-form-wrap"
            onKeyDownCapture={(event) => {
                if (
                    event.key === "ArrowDown" || event.key === "ArrowUp" ||
                    event.key === "Home" || event.key === "End"
                ) {
                    lastHighlightSourceRef.current = "keyboard";
                }
            }}
            onKeyDown={handleKeyDown}
        >
            <Autocomplete
                filter={false}
                open={isOpen}
                value={query}
                modal={false}
                disabled={disabled}
                container={defaultPortalContainer()}
                onOpenChange={(nextOpen) => {
                    if (!nextOpen) {
                        setDismissed(true);
                        setSelection(null);
                    }
                }}
                onValueChange={(nextValue, details) => {
                    if (details.reason === "item-press") {
                        details.cancel();
                        return;
                    }
                    submittedQueryRef.current = null;
                    cancelDeferredOpen();
                    clearCopiedCalc();
                    setResume(null);
                    setQuery(nextValue);
                    setFocused(true);
                    setDismissed(false);
                    setSelection(null);
                }}
                onHighlight={(key) => {
                    if (!key) {
                        setSelection(null);
                        return;
                    }
                    setSelection({
                        key,
                        source: lastHighlightSourceRef.current,
                    });
                }}
            >
                <search>
                    <form
                        className="search-form"
                        onSubmit={handleSubmit}
                    >
                        <div
                            className="search-frame relative flex items-center w-full h-[var(--search-height)] gap-0 py-[var(--space-search-inset-block)] px-[var(--space-search-inset-inline)] rounded-[var(--search-radius)]"
                            ref={frameRef}
                            data-keyboard-action={keyboardAction}
                            data-highlight-source={isOpen ? view.selection?.source : undefined}
                        >
                            <EngineSelector
                                engine={engine}
                                onEngineChange={onEngineChange}
                                reachability={reachability}
                                onCheck={onCheck}
                                isChecking={isChecking}
                            />
                            <label className="sr-only" htmlFor="search-query">
                                输入搜索词
                            </label>
                            <AutocompleteInput
                                ref={field}
                                id="search-query"
                                name="q"
                                className="flex-1 min-w-0 h-full border-0 outline-none bg-transparent text-[var(--foreground)] caret-[var(--accent)] py-0 ps-[var(--search-text-gap)] pe-[var(--space-2)] text-[length:var(--font-search-input-size)] leading-[var(--font-title-line-height)]"
                                autoComplete="off"
                                enterKeyHint="search"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                onCompositionStart={() => {
                                    composingRef.current = true;
                                    setComposing(true);
                                }}
                                onCompositionEnd={() => {
                                    composingRef.current = false;
                                    setComposing(false);
                                }}
                                onPointerDown={() => {
                                    pointerFocusUntilRef.current =
                                        performance.now() + 500;
                                }}
                                onFocus={(event) => {
                                    const isPointerFocus = performance.now() <=
                                        pointerFocusUntilRef.current;
                                    pointerFocusUntilRef.current = 0;
                                    setFocused(true);
                                    // Returning from a confirmation isn't a new search. Keep the
                                    // submitted answer visible until the user edits or refocuses.
                                    if (dismissed && event.relatedTarget?.closest?.('[role="alertdialog"]')) return;
                                    const trimmed = query.trim();
                                    if (
                                        submittedQueryRef.current !== null &&
                                        trimmed === submittedQueryRef.current
                                    ) {
                                        return;
                                    }
                                    if (isPointerFocus) {
                                        cancelDeferredOpen();
                                        deferredOpenRafRef.current =
                                            requestAnimationFrame(() => {
                                                deferredOpenRafRef.current =
                                                    null;
                                                if (
                                                    document.activeElement ===
                                                        field.current
                                                ) {
                                                    setDismissed(false);
                                                }
                                            });
                                        return;
                                    }
                                    setDismissed(false);
                                }}
                                onBlur={() => {
                                    pointerFocusUntilRef.current = 0;
                                    cancelDeferredOpen();
                                    setFocused(false);
                                    setSelection(null);
                                }}
                                placeholder="搜索"
                            />
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <span className="inline-flex shrink-0" />
                                    }
                                >
                                    <Button
                                        className="search-submit"
                                        variant="ghost"
                                        type="submit"
                                        disabled={disabled || !query.trim()}
                                        aria-label="搜索"
                                    >
                                        <ChromeIcon
                                            name="search"
                                            fallback={Search}
                                            size="1em"
                                            className="icon-lg"
                                        />
                                    </Button>
                                </TooltipTrigger>
                                <TooltipContent>搜索</TooltipContent>
                            </Tooltip>
                            {captureSweepKey > 0 && (
                                <span
                                    key={captureSweepKey}
                                    className="search-frame__capture-sweep absolute left-[var(--search-radius)] right-[var(--search-radius)] bottom-0 h-[1.5px] rounded-[var(--radius-pill)] pointer-events-none origin-left"
                                    aria-hidden="true"
                                    onAnimationEnd={() => {
                                        if (
                                            captureSweepTimerRef.current !==
                                                null
                                        ) {
                                            clearTimeout(
                                                captureSweepTimerRef.current,
                                            );
                                            captureSweepTimerRef.current = null;
                                        }
                                        setCaptureSweepKey(0);
                                    }}
                                />
                            )}
                        </div>
                    </form>
                </search>

                <span
                    className="sr-only"
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                >
                    {copiedCalc
                        ? copiedCalc.status === "copied"
                            ? `已复制计算结果：${copiedCalc.formatted}`
                            : "复制计算结果失败"
                        : copiedSnippet
                        ? copiedSnippet.status === "copied"
                            ? "已复制片段命令"
                            : "复制片段命令失败"
                        : isOpen && sources.settled
                        ? `${countOmniboxItems(groups)} 条建议`
                        : ""}
                </span>
                <AutocompleteContent
                    anchor={frameRef.current}
                    side={suggestionsLayout?.side ?? "bottom"}
                    align="start"
                    sideOffset={DEFAULT_SUGGESTIONS_GAP}
                    className="search-suggestions m-0 border border-[var(--border)] w-[var(--anchor-width,100%)] max-h-[min(360px,var(--available-height,360px))] overflow-y-auto p-1 rounded-[var(--shape-suggestions-radius)] z-[var(--elevation-suggestions)]"
                    onPointerMoveCapture={() => {
                        lastHighlightSourceRef.current = "pointer";
                    }}
                    style={suggestionsMaxHeight === null
                        ? undefined
                        : { maxHeight: suggestionsMaxHeight }}
                >
                    <div
                        ref={suggestionsOuterRef}
                        className="search-suggestions-viewport"
                        style={suggestionsMaxHeight === null ? undefined : {
                            maxHeight: Math.max(
                                0,
                                suggestionsMaxHeight - 8,
                            ),
                        }}
                    >
                        <div
                            ref={suggestionsInnerRef}
                            className="search-suggestions-stage"
                        >
                            <OmniboxListbox
                                id={listboxId}
                                view={visible}
                                keyboardAction={keyboardAction}
                                onSelect={(item) =>
                                    run(itemAction(item, resolved, false))}
                                onHover={(item) => {
                                    lastHighlightSourceRef.current = "pointer";
                                    setSelection({
                                        key: omniboxItemKey(item),
                                        source: "pointer",
                                    });
                                }}
                            />
                            {visible.onlineUnavailable && (
                                <p
                                    className="m-0 py-2 px-3 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                    data-omnibox-status="online-unavailable"
                                    role="status"
                                >
                                    联想暂不可用
                                </p>
                            )}
                            {visible.captureAction && (
                                <div
                                    className={visible.groups.length > 0 ||
                                            visible.onlineUnavailable
                                        ? "mt-1 pt-1 border-t border-[var(--border)]"
                                        : undefined}
                                >
                                    <button
                                        type="button"
                                        tabIndex={-1}
                                        className="suggestion-capture-btn w-full min-h-[var(--control-height)] flex items-center justify-between gap-3 px-3 border-0 rounded-[var(--shape-suggestions-inner-radius)] bg-transparent text-[var(--muted)] text-left cursor-pointer"
                                        disabled={disabled}
                                        onPointerDown={(event) =>
                                            event.preventDefault()}
                                        aria-keyshortcuts={showCaptureKey ? "Shift+Enter" : undefined}
                                        onClick={() => void capture()}
                                    >
                                        <span className="suggestion-item-main items-center min-w-0 flex-1">
                                            <NotebookPen
                                                size="1em"
                                                className="icon-sm suggestion-icon"
                                                aria-hidden="true"
                                            />
                                            <span className="truncate">
                                                {`记为文档：${visible.captureAction.query}`}
                                            </span>
                                        </span>
                                        {showCaptureKey && (
                                            <kbd className="command-key" aria-hidden="true">
                                                ⇧↵
                                            </kbd>
                                        )}
                                    </button>
                                    {onAppend && (
                                        <button
                                            type="button"
                                            className="suggestion-capture-btn w-full min-h-[var(--control-height)] flex items-center justify-between gap-3 px-3 border-0 rounded-[var(--shape-suggestions-inner-radius)] bg-transparent text-[var(--muted)] text-left cursor-pointer"
                                            disabled={disabled}
                                            aria-keyshortcuts={composing ? undefined : "Alt+Shift+Enter"}
                                            onPointerDown={(event) =>
                                                event.preventDefault()
                                            }
                                            onClick={() => void capture(true)}
                                        >
                                            追加到文档
                                            {!composing && (
                                                <kbd className="command-key" aria-hidden="true">
                                                    Alt ⇧↵
                                                </kbd>
                                            )}
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </AutocompleteContent>
            </Autocomplete>
        </div>
    );
}
