import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { Check, ChevronDownIcon } from "lucide-react";
import { ChromeIcon } from "./retro-pixel-icons.tsx";
import {
    Select as SelectPrimitive,
    SelectContent as SelectContentPrimitive,
    SelectGroup,
    SelectGroupLabel as SelectGroupLabelPrimitive,
    SelectItem as SelectItemPrimitive,
    SelectItemIndicator,
    SelectItemText,
    SelectSeparator as SelectSeparatorPrimitive,
    SelectTrigger as SelectTriggerPrimitive,
    SelectValue,
} from "@ui-sdk/react/select";
import { useEscapeLayerForOpenState } from "./escape-layer-stack.tsx";
import { defaultPortalContainer } from "./portal-container.ts";
import { cn } from "../../lib/utils.ts";

type SelectProps<T = string> = ComponentProps<typeof SelectPrimitive<T, false>>;

function Select<T = string>({
    open,
    defaultOpen,
    onOpenChange,
    container,
    ...props
}: SelectProps<T>) {
    const handleOpenChange = useEscapeLayerForOpenState(
        open,
        defaultOpen,
        onOpenChange,
    );
    return (
        <SelectPrimitive
            {...props}
            container={container ?? defaultPortalContainer()}
            open={open}
            defaultOpen={defaultOpen}
            onOpenChange={handleOpenChange}
        />
    );
}

type SelectTriggerProps =
    & Omit<
        ComponentProps<typeof SelectTriggerPrimitive>,
        "className" | "children"
    >
    & {
        className?: string;
        size?: "default" | "sm";
        children?: ReactNode;
    };

function SelectTrigger({
    className,
    size = "default",
    children,
    ...props
}: SelectTriggerProps) {
    return (
        <SelectTriggerPrimitive
            data-size={size}
            className={cn("select-trigger", className)}
            {...props}
        >
            <span className="select-trigger-value">{children}</span>
            <span
                data-slot="select-icon"
                className="select-trigger-indicator"
                aria-hidden="true"
            >
                <ChromeIcon
                    name="chevron-down"
                    fallback={ChevronDownIcon}
                    size="1em"
                    className="icon-md"
                />
            </span>
        </SelectTriggerPrimitive>
    );
}

const SELECT_POPUP_WIDTH_STYLE: CSSProperties = {
    minWidth: "max(200px, var(--anchor-width, 200px))",
    maxWidth:
        "min(calc(100vw - var(--space-6)), max(320px, var(--anchor-width, 320px)))",
};

type SelectContentProps =
    & Omit<
        ComponentProps<typeof SelectContentPrimitive>,
        "className" | "style" | "children"
    >
    & {
        className?: string;
        style?: CSSProperties;
        children?: ReactNode;
    };

function SelectContent({
    children,
    className,
    style,
    sideOffset = 6,
    align = "start",
    alignItemWithTrigger = false,
    ...props
}: SelectContentProps) {
    return (
        <SelectContentPrimitive
            sideOffset={sideOffset}
            align={align}
            alignItemWithTrigger={alignItemWithTrigger}
            className={cn("menu-popup select-popup select-list", className)}
            style={{ ...SELECT_POPUP_WIDTH_STYLE, ...style }}
            {...props}
        >
            {children}
        </SelectContentPrimitive>
    );
}

type SelectItemProps<T = string> =
    & Omit<
        ComponentProps<typeof SelectItemPrimitive<T>>,
        "className" | "children"
    >
    & {
        className?: string;
        children?: ReactNode;
    };

function SelectItem<T = string>({
    className,
    children,
    ...props
}: SelectItemProps<T>) {
    return (
        <SelectItemPrimitive
            className={cn("menu-item", className)}
            {...props}
        >
            <SelectItemText className="select-item-text">
                {children}
            </SelectItemText>
            <SelectItemIndicator
                keepMounted
                className="menu-item-indicator"
                aria-hidden="true"
            >
                <ChromeIcon
                    name="check"
                    fallback={Check}
                    size="1em"
                    className="icon-md"
                />
            </SelectItemIndicator>
        </SelectItemPrimitive>
    );
}

type SelectGroupLabelProps =
    & Omit<ComponentProps<typeof SelectGroupLabelPrimitive>, "className">
    & { className?: string };

function SelectGroupLabel({ className, ...props }: SelectGroupLabelProps) {
    return (
        <SelectGroupLabelPrimitive
            className={cn("menu-label", className)}
            {...props}
        />
    );
}

type SelectSeparatorProps =
    & Omit<ComponentProps<typeof SelectSeparatorPrimitive>, "className">
    & { className?: string };

function SelectSeparator({ className, ...props }: SelectSeparatorProps) {
    return (
        <SelectSeparatorPrimitive
            className={cn("menu-separator", className)}
            {...props}
        />
    );
}

export {
    Select,
    SelectContent,
    SelectGroup,
    SelectGroupLabel,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
};
