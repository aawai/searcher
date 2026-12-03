import type { ComponentProps, ReactNode } from "react";
import {
    AlertDialog as AlertDialogPrimitive,
    AlertDialogBackdrop,
    AlertDialogClose,
    AlertDialogContent as AlertDialogContentPrimitive,
    AlertDialogDescription,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import type { VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils.ts";
import { buttonVariants } from "./button.tsx";
import { useEscapeLayerForOpenState } from "./escape-layer-stack.tsx";
import {
    adaptFinalFocus,
    adaptInitialFocus,
    type CompatFinalFocus,
    type CompatInitialFocus,
} from "./focus-target.ts";
import { defaultPortalContainer } from "./portal-container.ts";

type AlertDialogProps = ComponentProps<typeof AlertDialogPrimitive>;

function AlertDialog({
    open,
    defaultOpen,
    onOpenChange,
    container,
    ...props
}: AlertDialogProps) {
    const handleOpenChange = useEscapeLayerForOpenState(
        open,
        defaultOpen,
        onOpenChange,
    );
    return (
        <AlertDialogPrimitive
            {...props}
            container={container ?? defaultPortalContainer()}
            open={open}
            defaultOpen={defaultOpen}
            onOpenChange={handleOpenChange}
        />
    );
}

function AlertDialogPortal({ children }: { children?: ReactNode }) {
    return <>{children}</>;
}

type AlertDialogOverlayProps =
    & Omit<ComponentProps<typeof AlertDialogBackdrop>, "className">
    & { className?: string };

function AlertDialogOverlay({ className, ...props }: AlertDialogOverlayProps) {
    return <AlertDialogBackdrop className={className} {...props} />;
}

type AlertDialogContentProps =
    & Omit<
        ComponentProps<typeof AlertDialogContentPrimitive>,
        "className" | "initialFocus" | "finalFocus"
    >
    & {
        className?: string;
        initialFocus?: CompatInitialFocus;
        finalFocus?: CompatFinalFocus;
    };

function AlertDialogContent({
    className,
    children,
    initialFocus,
    finalFocus,
    ...props
}: AlertDialogContentProps) {
    return (
        <>
            <AlertDialogOverlay />
            <AlertDialogContentPrimitive
                initialFocus={adaptInitialFocus(initialFocus)}
                finalFocus={adaptFinalFocus(finalFocus)}
                className={className}
                {...props}
            >
                {children}
            </AlertDialogContentPrimitive>
        </>
    );
}

function AlertDialogHeader({ className, ...props }: ComponentProps<"div">) {
    return (
        <div
            data-slot="alert-dialog-header"
            className={className}
            {...props}
        />
    );
}

function AlertDialogFooter({ className, ...props }: ComponentProps<"div">) {
    return (
        <div
            data-slot="alert-dialog-footer"
            className={className}
            {...props}
        />
    );
}

type AlertDialogActionProps =
    & ComponentProps<"button">
    & VariantProps<typeof buttonVariants>;

function AlertDialogAction({
    className,
    variant = "destructive",
    size,
    type = "button",
    ...props
}: AlertDialogActionProps) {
    // Plain button keeps data-slot="alert-dialog-action" and lets async
    // confirm handlers control closing without premature dismissal.
    return (
        <button
            type={type}
            data-slot="alert-dialog-action"
            className={cn(buttonVariants({ variant, size, className }))}
            {...props}
        />
    );
}

type AlertDialogCancelProps =
    & Omit<ComponentProps<typeof AlertDialogClose>, "className">
    & { className?: string };

function AlertDialogCancel({ className, ...props }: AlertDialogCancelProps) {
    return (
        <AlertDialogClose
            className={cn(buttonVariants({ variant: "outline" }), className)}
            {...props}
        />
    );
}

export {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogOverlay,
    AlertDialogPortal,
    AlertDialogTitle,
    AlertDialogTrigger,
};
