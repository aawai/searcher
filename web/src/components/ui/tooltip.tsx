import { type ComponentProps, type ReactNode, useEffect, useState } from "react";
import {
    createTooltipController,
    Tooltip as TooltipPrimitive,
    TooltipContent as TooltipContentPrimitive,
    TooltipTrigger,
} from "@ui-sdk/react/tooltip";
import {
    useEscapeLayerForOpenState,
    useOptionalEscapeLayerStack,
} from "./escape-layer-stack.tsx";
import { defaultPortalContainer } from "./portal-container.ts";
import { cn } from "../../lib/utils.ts";

export interface TooltipProviderProps {
    children?: ReactNode;
    delay?: number;
    closeDelay?: number;
    timeout?: number;
}

export function TooltipProvider({ children }: TooltipProviderProps) {
    return <>{children}</>;
}

type TooltipProps = ComponentProps<typeof TooltipPrimitive>;

export function Tooltip({
    open,
    defaultOpen,
    onOpenChange,
    delay = 400,
    disabled,
    container,
    controller,
    ...props
}: TooltipProps) {
    const stack = useOptionalEscapeLayerStack();
    const [internalController] = useState(() => createTooltipController());
    const activeController = controller ?? internalController;
    const handleOpenChange = useEscapeLayerForOpenState(
        open,
        defaultOpen,
        onOpenChange,
        "tooltip",
        !disabled,
    );
    useEffect(() => {
        if (disabled) {
            activeController.close();
        }
    }, [disabled, activeController]);
    return (
        <TooltipPrimitive
            {...props}
            controller={activeController}
            container={container ?? defaultPortalContainer()}
            delay={delay}
            disabled={disabled}
            open={open === undefined ? undefined : disabled ? false : open}
            defaultOpen={defaultOpen}
            onOpenChange={(nextOpen, details) => {
                // Focus restored by an Escape-dismissed overlay must not
                // immediately pop up a tooltip and intercept the next Escape.
                if (
                    nextOpen &&
                    (details.reason === "trigger-focus" ||
                        details.reason === "trigger-hover") &&
                    stack?.isRecentEscape()
                ) {
                    details.cancel();
                    return;
                }
                handleOpenChange(nextOpen, details);
            }}
        />
    );
}

export { TooltipTrigger };

export type TooltipContentProps =
    & Omit<ComponentProps<typeof TooltipContentPrimitive>, "className">
    & {
        className?: string;
    };

export function TooltipContent({
    className,
    children,
    side,
    sideOffset = 4,
    align,
    alignOffset,
    ...props
}: TooltipContentProps) {
    return (
        <TooltipContentPrimitive
            side={side}
            sideOffset={sideOffset}
            align={align}
            alignOffset={alignOffset}
            className={cn("tooltip-content", className)}
            {...props}
        >
            {children}
        </TooltipContentPrimitive>
    );
}
