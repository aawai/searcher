import type { ComponentProps, MouseEvent, ReactNode, RefObject } from "react";
import { Check, ChevronRight } from "lucide-react";
import { ChromeIcon } from "./retro-pixel-icons.tsx";
import {
    createMenuController,
    Menu as MenuPrimitive,
    MenuContent as MenuContentPrimitive,
    MenuGroup,
    MenuItem as MenuItemPrimitive,
    MenuItemIndicator,
    MenuRadioGroup as MenuRadioGroupPrimitive,
    MenuRadioItem as MenuRadioItemPrimitive,
    MenuSeparator as MenuSeparatorPrimitive,
    MenuSub,
    MenuSubContent as MenuSubContentPrimitive,
    MenuSubTrigger as MenuSubTriggerPrimitive,
    MenuTrigger,
} from "@ui-sdk/react/menu";
import { useEscapeLayerForOpenState } from "./escape-layer-stack.tsx";
import { adaptFinalFocus, type CompatFinalFocus } from "./focus-target.ts";
import { defaultPortalContainer } from "./portal-container.ts";
import { cn } from "../../lib/utils.ts";

type MenuAnchor = ComponentProps<typeof MenuContentPrimitive>["anchor"];

function resolveAnchor(
    anchor?: MenuAnchor | RefObject<HTMLElement | null> | null,
): MenuAnchor {
    if (!anchor) return undefined;
    if (typeof anchor === "object" && "current" in anchor) {
        return anchor.current ?? undefined;
    }
    return anchor;
}

type DropdownMenuProps = ComponentProps<typeof MenuPrimitive>;

function DropdownMenu({
    open,
    defaultOpen,
    onOpenChange,
    container,
    ...props
}: DropdownMenuProps) {
    const handleOpenChange = useEscapeLayerForOpenState(
        open,
        defaultOpen,
        onOpenChange,
    );
    return (
        <MenuPrimitive
            {...props}
            container={container ?? defaultPortalContainer()}
            open={open}
            defaultOpen={defaultOpen}
            onOpenChange={handleOpenChange}
        />
    );
}

type DropdownMenuContentProps =
    & Omit<
        ComponentProps<typeof MenuContentPrimitive>,
        "className" | "finalFocus" | "anchor"
    >
    & {
        className?: string;
        finalFocus?: CompatFinalFocus;
        anchor?: MenuAnchor | RefObject<HTMLElement | null> | null;
    };

function DropdownMenuContent({
    children,
    className,
    side,
    align,
    sideOffset = 8,
    alignOffset,
    collisionPadding,
    anchor,
    finalFocus,
    ...props
}: DropdownMenuContentProps) {
    return (
        <MenuContentPrimitive
            side={side}
            align={align}
            sideOffset={sideOffset}
            alignOffset={alignOffset}
            collisionPadding={collisionPadding}
            anchor={resolveAnchor(anchor)}
            finalFocus={adaptFinalFocus(finalFocus)}
            className={cn("menu-popup", className)}
            {...props}
        >
            {children}
        </MenuContentPrimitive>
    );
}

type DropdownMenuItemProps =
    & Omit<ComponentProps<typeof MenuItemPrimitive>, "className">
    & {
        className?: string;
        variant?: "default" | "destructive";
        closeOnClick?: boolean;
    };

function DropdownMenuItem({
    className,
    variant = "default",
    closeOnClick,
    closeOnSelect,
    onClick,
    onSelect,
    ...props
}: DropdownMenuItemProps) {
    return (
        <MenuItemPrimitive
            data-variant={variant}
            destructive={variant === "destructive" || undefined}
            closeOnSelect={closeOnSelect ?? closeOnClick}
            className={cn("menu-item", className)}
            onClick={onClick}
            onSelect={(event, details) => {
                onSelect?.(event, details);
                // ui-sdk MenuItem fires onSelect (not onClick) on keyboard Enter/Space.
                if (onClick && event.type !== "click") {
                    const synthetic = {
                        nativeEvent: event,
                        preventDefault: () => event.preventDefault(),
                        stopPropagation: () => event.stopPropagation(),
                        currentTarget: event.currentTarget,
                        target: event.target,
                    } as unknown as MouseEvent<HTMLDivElement>;
                    onClick(synthetic);
                }
            }}
            {...props}
        />
    );
}

type DropdownMenuSeparatorProps =
    & Omit<ComponentProps<typeof MenuSeparatorPrimitive>, "className">
    & { className?: string };

function DropdownMenuSeparator({
    className,
    ...props
}: DropdownMenuSeparatorProps) {
    return (
        <MenuSeparatorPrimitive
            className={cn("menu-separator", className)}
            {...props}
        />
    );
}

function DropdownMenuLabel({ className, ...props }: ComponentProps<"div">) {
    return (
        <div
            data-slot="dropdown-menu-label"
            className={cn("menu-label", className)}
            {...props}
        />
    );
}

type DropdownMenuRadioGroupProps<T extends string = string> = ComponentProps<
    typeof MenuRadioGroupPrimitive<T>
>;

function DropdownMenuRadioGroup<T extends string = string>(
    props: DropdownMenuRadioGroupProps<T>,
) {
    return <MenuRadioGroupPrimitive {...props} />;
}

type DropdownMenuRadioItemProps =
    & Omit<
        ComponentProps<typeof MenuRadioItemPrimitive>,
        "className" | "children"
    >
    & {
        className?: string;
        children?: ReactNode;
        closeOnClick?: boolean;
    };

function DropdownMenuRadioItem({
    className,
    children,
    closeOnClick,
    closeOnSelect,
    ...props
}: DropdownMenuRadioItemProps) {
    return (
        <MenuRadioItemPrimitive
            closeOnSelect={closeOnSelect ?? closeOnClick}
            className={cn("menu-item", className)}
            {...props}
        >
            {children}
            <MenuItemIndicator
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
            </MenuItemIndicator>
        </MenuRadioItemPrimitive>
    );
}

type DropdownMenuSubTriggerProps =
    & Omit<
        ComponentProps<typeof MenuSubTriggerPrimitive>,
        "className" | "children"
    >
    & {
        className?: string;
        children?: ReactNode;
    };

function DropdownMenuSubTrigger({
    className,
    children,
    ...props
}: DropdownMenuSubTriggerProps) {
    return (
        <MenuSubTriggerPrimitive
            className={cn("menu-item", className)}
            {...props}
        >
            {children}
            <ChromeIcon
                name="chevron-right"
                fallback={ChevronRight}
                size="1em"
                className="menu-item-indicator icon-sm"
                aria-hidden="true"
            />
        </MenuSubTriggerPrimitive>
    );
}

type DropdownMenuSubContentProps =
    & Omit<ComponentProps<typeof MenuSubContentPrimitive>, "className">
    & { className?: string };

function DropdownMenuSubContent({
    children,
    className,
    sideOffset = 4,
    ...props
}: DropdownMenuSubContentProps) {
    return (
        <MenuSubContentPrimitive
            sideOffset={sideOffset}
            className={cn("menu-popup", className)}
            {...props}
        >
            {children}
        </MenuSubContentPrimitive>
    );
}

export {
    createMenuController as createDropdownMenuController,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    MenuGroup as DropdownMenuGroup,
    MenuSub as DropdownMenuSub,
    MenuTrigger as DropdownMenuTrigger,
};
