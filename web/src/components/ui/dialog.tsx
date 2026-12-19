import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import {
    Dialog as DialogPrimitive,
    DialogBackdrop as DialogBackdropPrimitive,
    DialogClose,
    DialogContent as DialogContentPrimitive,
    DialogDescription,
    DialogTitle,
    DialogTrigger,
} from "@ui-sdk/react/dialog";
import { useEscapeLayerForOpenState } from "./escape-layer-stack.tsx";
import {
    adaptFinalFocus,
    adaptInitialFocus,
    type CompatFinalFocus,
    type CompatInitialFocus,
} from "./focus-target.ts";
import { defaultPortalContainer } from "./portal-container.ts";
import { cn } from "../../lib/utils.ts";

type DialogProps = ComponentProps<typeof DialogPrimitive>;

function Dialog({
    open,
    defaultOpen,
    onOpenChange,
    container,
    ...props
}: DialogProps) {
    const handleOpenChange = useEscapeLayerForOpenState(
        open,
        defaultOpen,
        onOpenChange,
    );
    return (
        <DialogPrimitive
            {...props}
            container={container ?? defaultPortalContainer()}
            open={open}
            defaultOpen={defaultOpen}
            onOpenChange={handleOpenChange}
        />
    );
}

function DialogPortal({ children }: { children?: ReactNode }) {
    return <>{children}</>;
}

type DialogBackdropProps =
    & Omit<ComponentProps<typeof DialogBackdropPrimitive>, "className">
    & { className?: string };

function DialogBackdrop({ className, ...props }: DialogBackdropProps) {
    return (
        <DialogBackdropPrimitive
            className={cn("dialog-backdrop", className)}
            {...props}
        />
    );
}

export type DialogSize = "sm" | "md" | "lg" | "wide";
export type DialogPlacement = "center" | "top" | "anchored";

export type DialogPopupProps =
    & Omit<
        ComponentProps<typeof DialogContentPrimitive>,
        "className" | "initialFocus" | "finalFocus"
    >
    & {
        className?: string;
        backdropClassName?: string;
        surface?: "grouped";
        size?: DialogSize;
        placement?: DialogPlacement;
        scrollable?: boolean;
        initialFocus?: CompatInitialFocus;
        finalFocus?: CompatFinalFocus;
    };

function DialogPopup({
    className,
    surface,
    size = "md",
    placement = "center",
    scrollable = false,
    initialFocus,
    finalFocus,
    ...props
}: DialogPopupProps) {
    return (
        <DialogContentPrimitive
            data-surface={surface}
            data-size={size}
            data-placement={placement}
            data-scrollable={scrollable || undefined}
            initialFocus={adaptInitialFocus(initialFocus)}
            finalFocus={adaptFinalFocus(finalFocus)}
            className={cn("dialog-panel", className)}
            {...props}
        />
    );
}

function DialogHeader({
    className,
    ...props
}: HTMLAttributes<HTMLDivElement>) {
    return (
        <div
            data-slot="dialog-header"
            className={className}
            {...props}
        />
    );
}

function DialogFooter({
    className,
    bordered = false,
    ...props
}: HTMLAttributes<HTMLDivElement> & { bordered?: boolean }) {
    return (
        <div
            data-slot="dialog-footer"
            data-bordered={bordered || undefined}
            className={className}
            {...props}
        />
    );
}

function DialogContent({
    className,
    backdropClassName,
    children,
    ...props
}: DialogPopupProps) {
    return (
        <>
            <DialogBackdrop className={backdropClassName} />
            <DialogPopup className={className} {...props}>
                {children}
            </DialogPopup>
        </>
    );
}

export {
    Dialog,
    DialogBackdrop,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogPopup,
    DialogPortal,
    DialogTitle,
    DialogTrigger,
};
