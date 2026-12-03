import { useCallback, useEffect, useMemo, useRef } from "react";
import { AlignLeft, FileCode2, FileText } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import {
    createDropdownMenuController,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";

export type DocumentViewMode = "continuous" | "page" | "source";

const MODES = [
    { mode: "continuous", label: "连续", current: "连续", Icon: AlignLeft },
    { mode: "page", label: "分页", current: "分页", Icon: FileText },
    {
        mode: "source",
        label: "Markdown 源码",
        current: "源码",
        Icon: FileCode2,
    },
] as const;

const HOVER_OPEN_DELAY_MS = 60;
const HOVER_CLOSE_DELAY_MS = 140;

export function DocumentModeSwitch({
    mode,
    pageDisabled,
    editorOwner,
    hasRichEditorFocus,
    getRichEditorElement,
    onChange,
}: {
    mode: DocumentViewMode;
    pageDisabled: boolean;
    editorOwner: string;
    hasRichEditorFocus: () => boolean;
    getRichEditorElement: () => HTMLElement | null;
    onChange: (mode: DocumentViewMode) => void;
}) {
    const active = MODES.find((item) => item.mode === mode) ?? MODES[0];
    const ActiveIcon = active.Icon;
    const controller = useMemo(() => createDropdownMenuController(), []);
    const openedByHoverRef = useRef(false);
    const hadRichFocusRef = useRef(false);
    const switchedToSourceRef = useRef(false);
    const closedByKeyboardRef = useRef(false);
    const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearHoverTimers = useCallback(() => {
        if (openTimerRef.current !== null) {
            clearTimeout(openTimerRef.current);
            openTimerRef.current = null;
        }
        if (closeTimerRef.current !== null) {
            clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
    }, []);

    useEffect(() => clearHoverTimers, [clearHoverTimers]);

    const scheduleHoverOpen = (pointerType: string) => {
        if (pointerType !== "mouse") return;
        clearHoverTimers();
        if (controller.isOpen()) return;
        openTimerRef.current = setTimeout(() => {
            openTimerRef.current = null;
            openedByHoverRef.current = true;
            void controller.open({ focus: "none", reason: "trigger-hover" });
        }, HOVER_OPEN_DELAY_MS);
    };

    const scheduleHoverClose = (pointerType: string) => {
        if (pointerType !== "mouse" || !openedByHoverRef.current) return;
        clearHoverTimers();
        closeTimerRef.current = setTimeout(() => {
            closeTimerRef.current = null;
            controller.close({ reason: "trigger-hover" });
        }, HOVER_CLOSE_DELAY_MS);
    };

    return (
        <div className="document-mode-switch">
            <DropdownMenu
                controller={controller}
                modal={false}
                onOpenChange={(nextOpen, details) => {
                    clearHoverTimers();
                    if (nextOpen) {
                        openedByHoverRef.current =
                            details.reason === "trigger-hover";
                        hadRichFocusRef.current = mode !== "source" &&
                            hasRichEditorFocus();
                        switchedToSourceRef.current = false;
                        closedByKeyboardRef.current = false;
                    } else {
                        // Clicking a hover-opened trigger promotes it instead of snapping shut.
                        if (
                            openedByHoverRef.current &&
                            details.reason === "trigger-press"
                        ) {
                            openedByHoverRef.current = false;
                            details.cancel();
                            return;
                        }
                        openedByHoverRef.current = false;
                        closedByKeyboardRef.current =
                            details.source === "keyboard" ||
                            details.reason === "escape-key";
                    }
                }}
            >
                <DropdownMenuTrigger
                    onPointerEnter={(event) =>
                        scheduleHoverOpen(event.pointerType)}
                    onPointerLeave={(event) =>
                        scheduleHoverClose(event.pointerType)}
                    render={
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={`视图模式，当前：${active.current}`}
                            title={`视图模式：${active.current}`}
                            className="document-mode-trigger"
                        />
                    }
                >
                    <ActiveIcon className="icon-sm" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    side="top"
                    align="start"
                    sideOffset={6}
                    aria-label="视图模式"
                    className="document-view-switch"
                    data-document-editor-owner={editorOwner}
                    onPointerEnter={(event) => {
                        if (event.pointerType === "mouse") clearHoverTimers();
                    }}
                    onPointerLeave={(event) =>
                        scheduleHoverClose(event.pointerType)}
                    finalFocus={() => {
                        if (
                            hadRichFocusRef.current &&
                            !switchedToSourceRef.current &&
                            !closedByKeyboardRef.current
                        ) {
                            return getRichEditorElement() ?? undefined;
                        }
                        return undefined;
                    }}
                >
                    <DropdownMenuRadioGroup
                        value={mode}
                        onValueChange={(next) => {
                            const option = MODES.find((item) =>
                                item.mode === next
                            );
                            if (!option) return;
                            if (option.mode === "source") {
                                switchedToSourceRef.current = true;
                            }
                            onChange(option.mode);
                        }}
                    >
                        {MODES.map(({ mode: option, label, Icon }) => (
                            <DropdownMenuRadioItem
                                key={option}
                                value={option}
                                disabled={option === "page" && pageDisabled}
                                closeOnSelect
                            >
                                <Icon className="icon-sm" aria-hidden="true" />
                                <span>{label}</span>
                            </DropdownMenuRadioItem>
                        ))}
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}
