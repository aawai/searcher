import {
    type KeyboardEvent,
    type RefObject,
    useCallback,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { cn } from "../../lib/utils.ts";
import { useEscapeLayer } from "../ui/escape-layer-stack.tsx";

export type InlineRenameVariant = "row" | "titlebar" | "heading" | "tile";

export interface InlineRenameInputProps {
    initialValue: string;
    ariaLabel: string;
    placeholder?: string;
    maxLength?: number;
    variant?: InlineRenameVariant;
    className?: string;
    allowEmpty?: boolean;
    validate?: (value: string) => string | null;
    onCommit: (nextValue: string) => Promise<void> | void;
    onCancel: () => void;
    onError?: (message: string) => void;
    restoreFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * Compact in-place rename editor for sidebar rows, tree nodes, title bars,
 * headings, and tile popovers. Uses inset focus ring (never clipped by
 * scroll containers), IME-safe Enter, Escape-over-blur mutual exclusion, and
 * priority Escape layer registration so closing rename inside a drawer never
 * dismisses the drawer.
 */
export function InlineRenameInput({
    initialValue,
    ariaLabel,
    placeholder,
    maxLength,
    variant = "row",
    className,
    allowEmpty = false,
    validate,
    onCommit,
    onCancel,
    onError,
    restoreFocusRef,
}: InlineRenameInputProps) {
    const [value, setValue] = useState(initialValue);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const settledRef = useRef(false);
    const readyForBlurRef = useRef(false);
    const composingRef = useRef(false);
    const hintId = useId();
    const errorId = useId();

    const restoreFocus = useCallback(() => {
        const focus = () => {
            const target = restoreFocusRef?.current;
            if (
                target &&
                target.isConnected &&
                !target.closest("[inert], [aria-hidden='true']")
            ) {
                target.focus({ preventScroll: true });
            }
        };
        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(focus);
        } else {
            queueMicrotask(focus);
        }
    }, [restoreFocusRef]);

    const cancel = useCallback(() => {
        if (settledRef.current || saving) return;
        settledRef.current = true;
        onCancel();
        restoreFocus();
    }, [onCancel, restoreFocus, saving]);

    useEscapeLayer(true, () => {
        cancel();
    }, "overlay");

    useEffect(() => {
        const input = inputRef.current;
        if (!input) return;
        let mounted = true;
        input.focus({ preventScroll: true });
        input.select();
        input.scrollIntoView?.({ block: "nearest" });
        // Closing menus may restore focus on the next frame; reclaim focus once
        // and defer blur-commit until that initial frame settles.
        if (typeof requestAnimationFrame === "function") {
            const raf = requestAnimationFrame(() => {
                if (!mounted) return;
                readyForBlurRef.current = true;
                if (!settledRef.current && input.ownerDocument.activeElement !== input) {
                    input.focus({ preventScroll: true });
                    input.select();
                }
            });
            return () => {
                mounted = false;
                cancelAnimationFrame(raf);
            };
        }
        readyForBlurRef.current = true;
        return () => {
            mounted = false;
        };
    }, []);

    useLayoutEffect(() => {
        if (!saving && error) inputRef.current?.focus({ preventScroll: true });
    }, [saving, error]);

    const commit = useCallback(async () => {
        if (settledRef.current || saving) return;
        const currentValue = inputRef.current?.value ?? value;
        const trimmed = currentValue.trim();
        if (!allowEmpty && !trimmed) {
            setValue(currentValue);
            setError("名称不能为空");
            return;
        }
        if (maxLength !== undefined && currentValue.length > maxLength) {
            setValue(currentValue);
            setError(`不能超过 ${maxLength} 字`);
            return;
        }
        const validationError = validate?.(currentValue);
        if (validationError) {
            setValue(currentValue);
            setError(validationError);
            return;
        }
        if (trimmed === initialValue.trim()) {
            settledRef.current = true;
            onCancel();
            restoreFocus();
            return;
        }
        setValue(currentValue);
        setError(null);
        settledRef.current = true;
        setSaving(true);
        try {
            await onCommit(trimmed);
            restoreFocus();
        } catch (err) {
            settledRef.current = false;
            const msg = err instanceof Error ? err.message : String(err);
            setError(msg);
            onError?.(msg);
        } finally {
            // A successful commit stays locked until the parent removes the editor.
            if (!settledRef.current) setSaving(false);
        }
    }, [
        allowEmpty,
        initialValue,
        maxLength,
        onCancel,
        onCommit,
        onError,
        restoreFocus,
        saving,
        validate,
        value,
    ]);

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        const nativeComposing = Boolean(
            (event.nativeEvent as { isComposing?: boolean }).isComposing,
        );
        // Stop navigation/drag keys from bubbling to tree rows, drag sensors,
        // or window titlebar handlers.
        if (
            event.key === "ArrowLeft" ||
            event.key === "ArrowRight" ||
            event.key === "ArrowUp" ||
            event.key === "ArrowDown" ||
            event.key === " " ||
            event.key === "Backspace" ||
            event.key === "Delete" ||
            event.key === "Home" ||
            event.key === "End" ||
            event.key === "F2"
        ) {
            event.stopPropagation();
            return;
        }
        if (event.key === "Escape") {
            event.stopPropagation();
            if (composingRef.current || nativeComposing) return;
            event.preventDefault();
            cancel();
            return;
        }
        if (event.key === "Enter") {
            event.stopPropagation();
            if (composingRef.current || nativeComposing) return;
            event.preventDefault();
            void commit();
        }
    };

    const describedBy = error ? `${errorId} ${hintId}` : hintId;

    return (
        <span
            className="inline-rename"
            data-variant={variant}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.stopPropagation()}
        >
            <input
                ref={inputRef}
                type="text"
                className={cn("inline-rename__input", className)}
                data-inline-rename-input=""
                data-variant={variant}
                aria-label={ariaLabel}
                aria-invalid={error ? "true" : undefined}
                aria-describedby={describedBy}
                placeholder={placeholder}
                maxLength={maxLength}
                disabled={saving}
                value={value}
                onChange={(e) => {
                    setValue(e.target.value);
                    if (error) setError(null);
                }}
                onCompositionStart={() => {
                    composingRef.current = true;
                }}
                onCompositionEnd={() => {
                    composingRef.current = false;
                }}
                onKeyDown={handleKeyDown}
                onBlur={() => {
                    if (
                        settledRef.current ||
                        saving ||
                        !readyForBlurRef.current
                    ) return;
                    void commit();
                }}
            />
            <span id={hintId} className="sr-only">
                按 Enter 保存，按 Escape 取消
            </span>
            {error && (
                <span
                    id={errorId}
                    role="alert"
                    className="inline-rename__error"
                >
                    {error}
                </span>
            )}
        </span>
    );
}
