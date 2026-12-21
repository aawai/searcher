import {
    createContext,
    type ComponentProps,
    type HTMLAttributes,
    type ReactElement,
    type ReactNode,
    useContext,
} from "react";
import {
    Drawer,
    DrawerBackdrop,
    DrawerClose as DrawerClosePrimitive,
    DrawerContent,
    DrawerDescription as DrawerDescriptionPrimitive,
    DrawerTitle as DrawerTitlePrimitive,
    DrawerTrigger as DrawerTriggerPrimitive,
} from "@ui-sdk/react/drawer";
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

const SheetWindowModeContext = createContext(false);

type SheetProps = ComponentProps<typeof Drawer> & {
    escapeLayer?: boolean;
    /** Defaults to "auto": confines sheet to owning WindowFrame when inside one. */
    scope?: "auto" | "viewport";
};

function Sheet({
    open,
    defaultOpen,
    onOpenChange,
    escapeLayer = true,
    side = "bottom",
    container,
    scope = "auto",
    dismissible,
    closeOnOutsidePress,
    children,
    ...props
}: SheetProps) {
    const surface = useWindowSurface();
    const useWindowMode = scope !== "viewport" && surface !== null;
    const handleOpenChange = useEscapeLayerForOpenState(
        open,
        defaultOpen,
        onOpenChange,
        "overlay",
        escapeLayer && !useWindowMode,
    );
    if (useWindowMode) {
        return (
            <SheetWindowModeContext.Provider value>
                <WindowModalRoot
                    role="dialog"
                    open={open}
                    defaultOpen={defaultOpen}
                    onOpenChange={onOpenChange as (open: boolean, details?: unknown) => void}
                    dismissible={dismissible}
                    closeOnOutsidePress={closeOnOutsidePress}
                    escapeLayer={escapeLayer}
                    side={side}
                >
                    {children}
                </WindowModalRoot>
            </SheetWindowModeContext.Provider>
        );
    }
    return (
        <SheetWindowModeContext.Provider value={false}>
            <Drawer
                side={side}
                {...props}
                dismissible={dismissible}
                closeOnOutsidePress={closeOnOutsidePress}
                container={container ?? defaultPortalContainer()}
                open={open}
                defaultOpen={defaultOpen}
                onOpenChange={handleOpenChange}
            >
                {children}
            </Drawer>
        </SheetWindowModeContext.Provider>
    );
}

function SheetPortal({ children }: { children?: ReactNode }) {
    return <>{children}</>;
}

type SheetBackdropProps =
    & Omit<ComponentProps<typeof DrawerBackdrop>, "className">
    & { className?: string };

function SheetBackdrop({ className, ...props }: SheetBackdropProps) {
    const inWindow = useContext(SheetWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalBackdrop
                slot="drawer-backdrop"
                className={cn("sheet-backdrop", className)}
                {...(props as ComponentProps<"div">)}
            />
        );
    }
    return (
        <DrawerBackdrop
            className={cn("sheet-backdrop", className)}
            {...props}
        />
    );
}

type SheetPopupProps =
    & Omit<
        ComponentProps<typeof DrawerContent>,
        "className" | "initialFocus" | "finalFocus"
    >
    & {
        className?: string;
        initialFocus?: CompatInitialFocus;
        finalFocus?: CompatFinalFocus;
    };

function SheetPopup({
    className,
    initialFocus,
    finalFocus,
    ...props
}: SheetPopupProps) {
    const inWindow = useContext(SheetWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalContent
                slot="drawer-content"
                initialFocus={initialFocus}
                finalFocus={finalFocus}
                className={cn("sheet", className)}
                {...(props as Omit<ComponentProps<"div">, "role">)}
            />
        );
    }
    return (
        <DrawerContent
            initialFocus={adaptInitialFocus(initialFocus)}
            finalFocus={adaptFinalFocus(finalFocus)}
            className={cn("sheet", className)}
            {...props}
        />
    );
}

type SheetTitleProps =
    & Omit<ComponentProps<typeof DrawerTitlePrimitive>, "className">
    & { className?: string };

function SheetTitle({ className, ...props }: SheetTitleProps) {
    const inWindow = useContext(SheetWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalTitle
                slot="drawer-title"
                className={cn("sheet-title", className)}
                {...(props as ComponentProps<"h2">)}
            />
        );
    }
    return (
        <DrawerTitlePrimitive
            className={cn("sheet-title", className)}
            {...props}
        />
    );
}

function SheetDescription({
    ...props
}: ComponentProps<typeof DrawerDescriptionPrimitive>) {
    const inWindow = useContext(SheetWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalDescription
                slot="drawer-description"
                {...(props as ComponentProps<"p">)}
            />
        );
    }
    return <DrawerDescriptionPrimitive {...props} />;
}

function SheetClose({
    render,
    ...props
}: ComponentProps<typeof DrawerClosePrimitive>) {
    const inWindow = useContext(SheetWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalClose
                slot="drawer-close"
                render={render as ReactElement | undefined}
                {...(props as ComponentProps<"button">)}
            />
        );
    }
    return <DrawerClosePrimitive render={render} {...props} />;
}

function SheetTrigger({
    render,
    ...props
}: ComponentProps<typeof DrawerTriggerPrimitive>) {
    const inWindow = useContext(SheetWindowModeContext);
    if (inWindow) {
        return (
            <WindowModalTrigger
                render={render as ReactElement | undefined}
                {...(props as ComponentProps<"button">)}
            />
        );
    }
    return <DrawerTriggerPrimitive render={render} {...props} />;
}

function SheetHeader({
    className,
    ...props
}: HTMLAttributes<HTMLDivElement>) {
    return (
        <div
            data-slot="sheet-header"
            className={cn("sheet-head", className)}
            {...props}
        />
    );
}

function SheetContent({
    className,
    children,
    ...props
}: SheetPopupProps) {
    return (
        <>
            <SheetBackdrop />
            <SheetPopup className={className} {...props}>
                {children}
            </SheetPopup>
        </>
    );
}

export {
    Sheet,
    SheetBackdrop,
    SheetClose,
    SheetContent,
    SheetDescription,
    SheetHeader,
    SheetPopup,
    SheetPortal,
    SheetTitle,
    SheetTrigger,
};
