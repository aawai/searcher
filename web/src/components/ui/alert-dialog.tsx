import {
    createContext,
    type ComponentProps,
    type ReactElement,
    type ReactNode,
    useContext,
} from "react";
import {
    AlertDialog as AlertDialogPrimitive,
    AlertDialogBackdrop,
    AlertDialogClose,
    AlertDialogContent as AlertDialogContentPrimitive,
    AlertDialogDescription as AlertDialogDescriptionPrimitive,
    AlertDialogTitle as AlertDialogTitlePrimitive,
    AlertDialogTrigger as AlertDialogTriggerPrimitive,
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
import {
    WindowModalBackdrop,
    WindowModalClose,
    WindowModalContent,
    WindowModalDescription,
    WindowModalRoot,
    WindowModalTitle,
    WindowModalTrigger,
} from "./window-modal.tsx";
import { useWindowSurface } from "./window-surface.tsx";

const AlertDialogWindowModeContext = createContext(false);

type AlertDialogProps = ComponentProps<typeof AlertDialogPrimitive> & {
    /** Defaults to "auto": confines alert dialog to owning WindowFrame when inside one. */
    scope?: "auto" | "viewport";
};

function AlertDialog({
    open,
    defaultOpen,
    onOpenChange,
    container,
    scope = "auto",
    dismissible,
    children,
    ...props
}: AlertDialogProps) {
    const surface = useWindowSurface();
    const useWindowMode = scope !== "viewport" && surface !== null;
    const handleOpenChange = useEscapeLayerForOpenState(
        open,
        defaultOpen,
        onOpenChange,
        "overlay",
        !useWindowMode,
    );
    if (useWindowMode) {
        return (
            <AlertDialogWindowModeContext.Provider value>
                <WindowModalRoot
                    role="alertdialog"
                    open={open}
                    defaultOpen={defaultOpen}
                    onOpenChange={onOpenChange as (open: boolean, details?: unknown) => void}
                    dismissible={dismissible}
                    closeOnOutsidePress={false}
                >
                    {children}
                </WindowModalRoot>
            </AlertDialogWindowModeContext.Provider>
        );
    }
    return (
        <AlertDialogWindowModeContext.Provider value={false}>
            <AlertDialogPrimitive
                {...props}
                dismissible={dismissible}
                container={container ?? defaultPortalContainer()}
                open={open}
                defaultOpen={defaultOpen}
                onOpenChange={handleOpenChange}
            >
                {children}
            </AlertDialogPrimitive>
        </AlertDialogWindowModeContext.Provider>
    );
}

function AlertDialogTrigger({
    render,
    ...props
}: ComponentProps<typeof AlertDialogTriggerPrimitive>) {
    const inWindow = useContext(AlertDialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalTrigger
                render={render as ReactElement | undefined}
                {...(props as ComponentProps<"button">)}
            />
        );
    }
    return <AlertDialogTriggerPrimitive render={render} {...props} />;
}

function AlertDialogTitle({
    ...props
}: ComponentProps<typeof AlertDialogTitlePrimitive>) {
    const inWindow = useContext(AlertDialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalTitle
                slot="alert-dialog-title"
                {...(props as ComponentProps<"h2">)}
            />
        );
    }
    return <AlertDialogTitlePrimitive {...props} />;
}

function AlertDialogDescription({
    ...props
}: ComponentProps<typeof AlertDialogDescriptionPrimitive>) {
    const inWindow = useContext(AlertDialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalDescription
                slot="alert-dialog-description"
                {...(props as ComponentProps<"p">)}
            />
        );
    }
    return <AlertDialogDescriptionPrimitive {...props} />;
}

function AlertDialogPortal({ children }: { children?: ReactNode }) {
    return <>{children}</>;
}

type AlertDialogOverlayProps =
    & Omit<ComponentProps<typeof AlertDialogBackdrop>, "className">
    & { className?: string };

function AlertDialogOverlay({ className, ...props }: AlertDialogOverlayProps) {
    const inWindow = useContext(AlertDialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalBackdrop
                slot="alert-dialog-backdrop"
                className={className}
                {...(props as ComponentProps<"div">)}
            />
        );
    }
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
    const inWindow = useContext(AlertDialogWindowModeContext);
    if (inWindow) {
        return (
            <>
                <AlertDialogOverlay />
                <WindowModalContent
                    slot="alert-dialog-content"
                    initialFocus={initialFocus}
                    finalFocus={finalFocus}
                    className={className}
                    {...(props as Omit<ComponentProps<"div">, "role" | "children">)}
                >
                    {children as ReactNode}
                </WindowModalContent>
            </>
        );
    }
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

function AlertDialogCancel({
    className,
    render,
    ...props
}: AlertDialogCancelProps) {
    const inWindow = useContext(AlertDialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalClose
                slot="alert-dialog-cancel"
                render={render as ReactElement | undefined}
                className={cn(buttonVariants({ variant: "outline" }), className)}
                {...(props as ComponentProps<"button">)}
            />
        );
    }
    return (
        <AlertDialogClose
            render={render}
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
