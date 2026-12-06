import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../components/ui/alert-dialog.tsx";

/** Keeps the last non-null value so closing dialogs retain their content during exit transitions. */
export function useLastDefined<T>(value: T | null): T | null {
    const lastRef = useRef<T | null>(null);
    if (value !== null) {
        lastRef.current = value;
    }
    return value ?? lastRef.current;
}

/** Clears a transient notice (e.g. saved timestamp or status banner) after `delayMs`. */
export function useAutoClear(
    active: boolean,
    onClear: () => void,
    delayMs: number,
) {
    useEffect(() => {
        if (!active) return;
        const timer = setTimeout(onClear, delayMs);
        return () => clearTimeout(timer);
    }, [active, delayMs]);
}

export interface ConfirmAlertDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    finalFocus?: RefObject<HTMLElement | null>;
    contentTestId?: string;
    title: ReactNode;
    description: ReactNode;
    cancelLabel?: string;
    cancelTestId?: string;
    confirmLabel: ReactNode;
    confirmVariant?: "default" | "destructive";
    confirmTestId?: string;
    agentConfirm?: string;
    busy?: boolean;
    onConfirm: () => void;
}

export function ConfirmAlertDialog({
    open,
    onOpenChange,
    finalFocus,
    contentTestId,
    title,
    description,
    cancelLabel = "取消",
    cancelTestId,
    confirmLabel,
    confirmVariant = "destructive",
    confirmTestId,
    agentConfirm,
    busy = false,
    onConfirm,
}: ConfirmAlertDialogProps) {
    return (
        <AlertDialog
            open={open}
            onOpenChange={(nextOpen) => {
                if (!busy) onOpenChange(nextOpen);
            }}
        >
            <AlertDialogContent
                finalFocus={finalFocus}
                data-testid={contentTestId}
            >
                <AlertDialogHeader>
                    <AlertDialogTitle>{title}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {description}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel
                        disabled={busy}
                        data-testid={cancelTestId}
                    >
                        {cancelLabel}
                    </AlertDialogCancel>
                    <AlertDialogAction
                        type="button"
                        variant={confirmVariant}
                        disabled={busy}
                        data-agent-confirm={agentConfirm}
                        data-testid={confirmTestId}
                        onClick={onConfirm}
                    >
                        {confirmLabel}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
