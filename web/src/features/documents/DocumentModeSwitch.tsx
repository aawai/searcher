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
        label: "源码",
        current: "源码",
        Icon: FileCode2,
    },
] as const;

const HOVER_OPEN_DELAY_MS = 60;
const HOVER_CLOSE_DELAY_MS = 140;

export function DocumentModeSwitch({
    mode,
    pageDisabled,
    compact = false,
    editorOwner,
    hasRichEditorFocus,
    getRichEditorElement,
    onChange,
}: {
    mode: DocumentViewMode;
    pageDisabled: boolean;
    compact?: boolean;
    editorOwner: string;
    hasRichEditorFocus: () => boolean;
    getRichEditorElement: () => HTMLElement | null;
    onChange: (mode: DocumentViewMode) => void;
}) {
    const active = MODES.find((item) => item.mode === mode) ?? MODES[0];
    const controller = useMemo(() => createDropdownMenuController(), []);
    const flags = useRef({
        openedByHover: false,
        hadRichFocus: false,
        switchedToSource: false,
        closedByKeyboard: false,
    });
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearHoverTimer = useCallback(() => {
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    }, []);
    useEffect(() => clearHoverTimer, [clearHoverTimer]);

    const scheduleHover = (pointerType: string, open: boolean) => {
        if (pointerType !== "mouse") return;
        if (open ? controller.isOpen() : !flags.current.openedByHover) return;
        clearHoverTimer();
        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            if (open) {
                flags.current.openedByHover = true;
                void controller.open({
                    focus: "none",
                    reason: "trigger-hover",
                });
            } else {
                controller.close({ reason: "trigger-hover" });
            }
        }, open ? HOVER_OPEN_DELAY_MS : HOVER_CLOSE_DELAY_MS);
    };

    return (
        <div className="document-mode-switch flex min-w-0 flex-none items-center">
            <DropdownMenu
                controller={controller}
                modal={false}
                onOpenChange={(nextOpen, details) => {
                    clearHoverTimer();
                    if (nextOpen) {
                        flags.current = {
                            openedByHover: details.reason === "trigger-hover",
                            hadRichFocus: mode !== "source" &&
                                hasRichEditorFocus(),
                            switchedToSource: false,
                            closedByKeyboard: false,
                        };
                        return;
                    }
                    // Clicking a hover-opened trigger promotes it instead of snapping shut.
                    if (
                        flags.current.openedByHover &&
                        details.reason === "trigger-press"
                    ) {
                        flags.current.openedByHover = false;
                        details.cancel();
                        return;
                    }
                    flags.current.openedByHover = false;
                    flags.current.closedByKeyboard =
                        details.source === "keyboard" ||
                        details.reason === "escape-key";
                }}
            >
                <DropdownMenuTrigger
                    onPointerEnter={(e) => scheduleHover(e.pointerType, true)}
                    onPointerLeave={(e) => scheduleHover(e.pointerType, false)}
                    render={
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            data-doc-mode-trigger=""
                            data-doc-mode-current={mode}
                            aria-label={`视图模式，当前：${active.current}`}
                            className="document-mode-trigger"
                        />
                    }
                >
                    <active.Icon className="icon-sm" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                    side={compact ? "top" : "right"}
                    align={compact ? "start" : "center"}
                    sideOffset={compact ? 6 : 4}
                    aria-label="视图模式"
                    className={compact
                        ? "document-view-switch min-w-[168px]"
                        : "document-view-switch document-view-switch--inline"}
                    data-doc-mode-menu=""
                    data-doc-mode-layout={compact ? "menu" : "inline"}
                    data-document-editor-owner={editorOwner}
                    onPointerEnter={(e) => {
                        if (e.pointerType === "mouse") clearHoverTimer();
                    }}
                    onPointerLeave={(e) => scheduleHover(e.pointerType, false)}
                    onKeyDown={(e) => {
                        if (
                            compact ||
                            (e.key !== "ArrowRight" && e.key !== "ArrowLeft")
                        ) {
                            return;
                        }
                        const items = Array.from(
                            e.currentTarget.querySelectorAll<HTMLElement>(
                                '[role="menuitemradio"]:not([aria-disabled="true"]):not([data-disabled])',
                            ),
                        );
                        if (items.length === 0) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const currentIndex = items.indexOf(
                            document.activeElement as HTMLElement,
                        );
                        const step = e.key === "ArrowRight" ? 1 : -1;
                        const nextIndex = currentIndex === -1
                            ? (step > 0 ? 0 : items.length - 1)
                            : (currentIndex + step + items.length) %
                                items.length;
                        items[nextIndex].focus();
                    }}
                    finalFocus={() =>
                        flags.current.hadRichFocus &&
                            !flags.current.switchedToSource &&
                            !flags.current.closedByKeyboard
                            ? getRichEditorElement() ?? undefined
                            : undefined}
                >
                    <DropdownMenuRadioGroup
                        value={mode}
                        className={compact
                            ? undefined
                            : "document-view-switch__group"}
                        onValueChange={(next) => {
                            const option = MODES.find((m) => m.mode === next);
                            if (!option) return;
                            if (option.mode === "source") {
                                flags.current.switchedToSource = true;
                            }
                            onChange(option.mode);
                        }}
                    >
                        {MODES.map(({ mode: option, label, Icon }) => (
                            <DropdownMenuRadioItem
                                key={option}
                                value={option}
                                data-doc-mode={option}
                                className={compact
                                    ? undefined
                                    : "document-view-switch__item"}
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
