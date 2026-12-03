import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import {
    Drawer,
    DrawerBackdrop,
    DrawerClose,
    DrawerContent,
    DrawerDescription,
    DrawerTitle,
    DrawerTrigger,
} from "@ui-sdk/react/drawer";
import { useEscapeLayerForOpenState } from "./escape-layer-stack.tsx";
import {
    adaptFinalFocus,
    adaptInitialFocus,
    type CompatFinalFocus,
    type CompatInitialFocus,
} from "./focus-target.ts";
import { defaultPortalContainer } from "./portal-container.ts";
import { cn } from "../../lib/utils.ts";

type SheetProps = ComponentProps<typeof Drawer> & {
    escapeLayer?: boolean;
};

function Sheet({
    open,
    defaultOpen,
    onOpenChange,
    escapeLayer = true,
    side = "bottom",
    container,
    ...props
}: SheetProps) {
    const handleOpenChange = useEscapeLayerForOpenState(
        open,
        defaultOpen,
        onOpenChange,
        "overlay",
        escapeLayer,
    );
    return (
        <Drawer
            side={side}
            {...props}
            container={container ?? defaultPortalContainer()}
            open={open}
            defaultOpen={defaultOpen}
            onOpenChange={handleOpenChange}
        />
    );
}

function SheetPortal({ children }: { children?: ReactNode }) {
    return <>{children}</>;
}

type SheetBackdropProps =
    & Omit<ComponentProps<typeof DrawerBackdrop>, "className">
    & { className?: string };

function SheetBackdrop({ className, ...props }: SheetBackdropProps) {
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
    & Omit<ComponentProps<typeof DrawerTitle>, "className">
    & { className?: string };

function SheetTitle({ className, ...props }: SheetTitleProps) {
    return (
        <DrawerTitle
            className={cn("sheet-title", className)}
            {...props}
        />
    );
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
    DrawerClose as SheetClose,
    DrawerDescription as SheetDescription,
    DrawerTrigger as SheetTrigger,
    Sheet,
    SheetBackdrop,
    SheetContent,
    SheetHeader,
    SheetPopup,
    SheetPortal,
    SheetTitle,
};
