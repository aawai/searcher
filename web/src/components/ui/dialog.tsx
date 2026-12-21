import {
    createContext,
    type ComponentProps,
    type HTMLAttributes,
    type ReactElement,
    type ReactNode,
    useContext,
} from "react";
import {
    Dialog as DialogPrimitive,
    DialogBackdrop as DialogBackdropPrimitive,
    DialogClose as DialogClosePrimitive,
    DialogContent as DialogContentPrimitive,
    DialogDescription as DialogDescriptionPrimitive,
    DialogTitle as DialogTitlePrimitive,
    DialogTrigger as DialogTriggerPrimitive,
} from "@ui-sdk/react/dialog";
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
import { cn } from "../../lib/utils.ts";

const DialogWindowModeContext = createContext(false);

type DialogProps = ComponentProps<typeof DialogPrimitive> & {
    /** Defaults to "auto": confines dialog to owning WindowFrame when inside one. */
    scope?: "auto" | "viewport";
};

function Dialog({
    open,
    defaultOpen,
    onOpenChange,
    container,
    scope = "auto",
    dismissible,
    closeOnOutsidePress,
    children,
    ...props
}: DialogProps) {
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
            <DialogWindowModeContext.Provider value>
                <WindowModalRoot
                    role="dialog"
                    open={open}
                    defaultOpen={defaultOpen}
                    onOpenChange={onOpenChange as (open: boolean, details?: unknown) => void}
                    dismissible={dismissible}
                    closeOnOutsidePress={closeOnOutsidePress}
                >
                    {children}
                </WindowModalRoot>
            </DialogWindowModeContext.Provider>
        );
    }
    return (
        <DialogWindowModeContext.Provider value={false}>
            <DialogPrimitive
                {...props}
                dismissible={dismissible}
                closeOnOutsidePress={closeOnOutsidePress}
                container={container ?? defaultPortalContainer()}
                open={open}
                defaultOpen={defaultOpen}
                onOpenChange={handleOpenChange}
            >
                {children}
            </DialogPrimitive>
        </DialogWindowModeContext.Provider>
    );
}

function DialogTrigger({
    render,
    ...props
}: ComponentProps<typeof DialogTriggerPrimitive>) {
    const inWindow = useContext(DialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalTrigger
                render={render as ReactElement | undefined}
                {...(props as ComponentProps<"button">)}
            />
        );
    }
    return <DialogTriggerPrimitive render={render} {...props} />;
}

function DialogTitle({
    ...props
}: ComponentProps<typeof DialogTitlePrimitive>) {
    const inWindow = useContext(DialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalTitle
                slot="dialog-title"
                {...(props as ComponentProps<"h2">)}
            />
        );
    }
    return <DialogTitlePrimitive {...props} />;
}

function DialogDescription({
    ...props
}: ComponentProps<typeof DialogDescriptionPrimitive>) {
    const inWindow = useContext(DialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalDescription
                slot="dialog-description"
                {...(props as ComponentProps<"p">)}
            />
        );
    }
    return <DialogDescriptionPrimitive {...props} />;
}

function DialogClose({
    render,
    ...props
}: ComponentProps<typeof DialogClosePrimitive>) {
    const inWindow = useContext(DialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalClose
                slot="dialog-close"
                render={render as ReactElement | undefined}
                {...(props as ComponentProps<"button">)}
            />
        );
    }
    return <DialogClosePrimitive render={render} {...props} />;
}

function DialogPortal({ children }: { children?: ReactNode }) {
    return <>{children}</>;
}

type DialogBackdropProps =
    & Omit<ComponentProps<typeof DialogBackdropPrimitive>, "className">
    & { className?: string };

function DialogBackdrop({ className, ...props }: DialogBackdropProps) {
    const inWindow = useContext(DialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalBackdrop
                slot="dialog-backdrop"
                className={cn("dialog-backdrop", className)}
                {...(props as ComponentProps<"div">)}
            />
        );
    }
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
    const inWindow = useContext(DialogWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalContent
                slot="dialog-content"
                data-surface={surface}
                data-size={size}
                data-placement={placement}
                data-scrollable={scrollable || undefined}
                initialFocus={initialFocus}
                finalFocus={finalFocus}
                className={cn("dialog-panel", className)}
                {...(props as Omit<ComponentProps<"div">, "role">)}
            />
        );
    }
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
