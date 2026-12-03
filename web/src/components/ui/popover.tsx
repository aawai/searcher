import type { ComponentProps } from "react";
import {
    Popover as PopoverPrimitive,
    PopoverClose,
    PopoverContent as PopoverContentPrimitive,
    PopoverDescription,
    PopoverTitle,
    PopoverTrigger,
} from "@ui-sdk/react/popover";
import { useEscapeLayerForOpenState } from "./escape-layer-stack.tsx";
import {
    adaptFinalFocus,
    adaptInitialFocus,
    type CompatFinalFocus,
    type CompatInitialFocus,
} from "./focus-target.ts";
import { defaultPortalContainer } from "./portal-container.ts";

type PopoverProps = ComponentProps<typeof PopoverPrimitive>;

function Popover({
    open,
    defaultOpen,
    onOpenChange,
    container,
    ...props
}: PopoverProps) {
    const handleOpenChange = useEscapeLayerForOpenState(
        open,
        defaultOpen,
        onOpenChange,
    );
    return (
        <PopoverPrimitive
            {...props}
            container={container ?? defaultPortalContainer()}
            open={open}
            defaultOpen={defaultOpen}
            onOpenChange={handleOpenChange}
        />
    );
}

export type PopoverContentProps =
    & Omit<
        ComponentProps<typeof PopoverContentPrimitive>,
        "className" | "initialFocus" | "finalFocus"
    >
    & {
        className?: string;
        initialFocus?: CompatInitialFocus;
        finalFocus?: CompatFinalFocus;
    };

function PopoverContent({
    children,
    className,
    side = "top",
    sideOffset = 8,
    align = "start",
    alignOffset,
    collisionPadding,
    initialFocus,
    finalFocus,
    ...props
}: PopoverContentProps) {
    return (
        <PopoverContentPrimitive
            side={side}
            sideOffset={sideOffset}
            align={align}
            alignOffset={alignOffset}
            collisionPadding={collisionPadding}
            initialFocus={adaptInitialFocus(initialFocus)}
            finalFocus={adaptFinalFocus(finalFocus)}
            className={className}
            {...props}
        >
            {children}
        </PopoverContentPrimitive>
    );
}

export {
    Popover,
    PopoverClose,
    PopoverContent,
    PopoverDescription,
    PopoverTitle,
    PopoverTrigger,
};
