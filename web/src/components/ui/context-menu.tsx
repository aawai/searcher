import {
    type ComponentProps,
    createContext,
    type MouseEvent,
    type ReactNode,
    type RefObject,
    useContext,
    useRef,
} from "react";
import { Check, ChevronRight } from "lucide-react";
import { ChromeIcon } from "./retro-pixel-icons.tsx";
import {
    Menu as MenuPrimitive,
    MenuContent as MenuContentPrimitive,
    MenuContextTrigger as MenuContextTriggerPrimitive,
    MenuItem as MenuItemPrimitive,
    MenuItemIndicator,
    MenuRadioGroup as MenuRadioGroupPrimitive,
    MenuRadioItem as MenuRadioItemPrimitive,
    MenuSeparator as MenuSeparatorPrimitive,
    MenuSub,
    MenuSubContent as MenuSubContentPrimitive,
    MenuSubTrigger as MenuSubTriggerPrimitive,
} from "@ui-sdk/react/menu";
import { useEscapeLayerForOpenState } from "./escape-layer-stack.tsx";
import { adaptFinalFocus, type CompatFinalFocus } from "./focus-target.ts";
import { defaultPortalContainer } from "./portal-container.ts";
import { cn } from "../../lib/utils.ts";

const ContextMenuGuardContext = createContext<RefObject<boolean> | null>(null);

function isInnerContextTrigger(
    target: EventTarget | null,
    currentTarget: EventTarget | null,
): boolean {
    const el = target instanceof Element
        ? target
        : target instanceof Node
        ? target.parentElement
        : null;
    if (!el || !(currentTarget instanceof Element)) return false;
    return el.closest('[data-slot="menu-context-trigger"]') !== currentTarget;
}

type ContextMenuProps = ComponentProps<typeof MenuPrimitive>;

function ContextMenu({
    open,
    defaultOpen,
    onOpenChange,
    container,
    ...props
}: ContextMenuProps) {
    const suppressOpenRef = useRef(false);
    const handleOpenChange = useEscapeLayerForOpenState(
        open,
        defaultOpen,
        onOpenChange,
    );
    return (
        <ContextMenuGuardContext.Provider value={suppressOpenRef}>
            <MenuPrimitive
                {...props}
                container={container ?? defaultPortalContainer()}
                open={open}
                defaultOpen={defaultOpen}
                onOpenChange={(nextOpen, details) => {
                    if (nextOpen && suppressOpenRef.current) {
                        details.cancel();
                        return;
                    }
                    handleOpenChange(nextOpen, details);
                }}
            />
        </ContextMenuGuardContext.Provider>
    );
}

type ContextMenuTriggerProps = ComponentProps<
    typeof MenuContextTriggerPrimitive
>;

function ContextMenuTrigger({
    onContextMenuCapture,
    onPointerDownCapture,
    onTouchStartCapture,
    onKeyDownCapture,
    onTouchEnd,
    ...props
}: ContextMenuTriggerProps) {
    const suppressOpenRef = useContext(ContextMenuGuardContext);
    const updateSuppress = (
        target: EventTarget | null,
        currentTarget: EventTarget | null,
    ) => {
        if (suppressOpenRef) {
            suppressOpenRef.current = isInnerContextTrigger(
                target,
                currentTarget,
            );
        }
    };
    return (
        <MenuContextTriggerPrimitive
            {...props}
            onContextMenuCapture={(event) => {
                updateSuppress(event.target, event.currentTarget);
                onContextMenuCapture?.(event);
            }}
            onPointerDownCapture={(event) => {
                updateSuppress(event.target, event.currentTarget);
                onPointerDownCapture?.(event);
            }}
            onTouchStartCapture={(event) => {
                updateSuppress(event.target, event.currentTarget);
                onTouchStartCapture?.(event);
            }}
            onKeyDownCapture={(event) => {
                if (
                    event.key === "ContextMenu" ||
                    (event.shiftKey && event.key === "F10")
                ) {
                    updateSuppress(event.target, event.currentTarget);
                }
                onKeyDownCapture?.(event);
            }}
            onTouchEnd={(event) => {
                // Releasing a long press must not activate the underlying tile.
                if (event.currentTarget.hasAttribute("data-open")) {
                    event.preventDefault();
                }
                onTouchEnd?.(event);
            }}
        />
    );
}

type ContextMenuContentProps =
    & Omit<
        ComponentProps<typeof MenuContentPrimitive>,
        "className" | "finalFocus" | "render"
    >
    & {
        className?: string;
        finalFocus?: CompatFinalFocus;
    };

function ContextMenuContent({
    className,
    children,
    sideOffset = 4,
    finalFocus,
    ...props
}: ContextMenuContentProps) {
    return (
        <MenuContentPrimitive
            sideOffset={sideOffset}
            finalFocus={adaptFinalFocus(finalFocus)}
            className={cn("menu-popup", className)}
            render={(contentProps) => (
                <div {...contentProps} data-slot="context-menu-content" />
            )}
            {...props}
        >
            {children}
        </MenuContentPrimitive>
    );
}

type ContextMenuItemProps =
    & Omit<ComponentProps<typeof MenuItemPrimitive>, "className">
    & {
        className?: string;
        variant?: "default" | "destructive";
        closeOnClick?: boolean;
    };

function ContextMenuItem({
    className,
    variant = "default",
    closeOnClick,
    closeOnSelect,
    onClick,
    onSelect,
    ...props
}: ContextMenuItemProps) {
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

type ContextMenuSeparatorProps =
    & Omit<ComponentProps<typeof MenuSeparatorPrimitive>, "className">
    & { className?: string };

function ContextMenuSeparator({
    className,
    ...props
}: ContextMenuSeparatorProps) {
    return (
        <MenuSeparatorPrimitive
            className={cn("menu-separator", className)}
            {...props}
        />
    );
}

function ContextMenuLabel({ className, ...props }: ComponentProps<"div">) {
    return (
        <div
            data-slot="context-menu-label"
            className={cn("menu-label", className)}
            {...props}
        />
    );
}

type ContextMenuRadioGroupProps<T extends string = string> = ComponentProps<
    typeof MenuRadioGroupPrimitive<T>
>;

function ContextMenuRadioGroup<T extends string = string>(
    props: ContextMenuRadioGroupProps<T>,
) {
    return <MenuRadioGroupPrimitive {...props} />;
}

type ContextMenuRadioItemProps =
    & Omit<
        ComponentProps<typeof MenuRadioItemPrimitive>,
        "className" | "children"
    >
    & {
        className?: string;
        children?: ReactNode;
        closeOnClick?: boolean;
    };

function ContextMenuRadioItem({
    className,
    children,
    closeOnClick,
    closeOnSelect,
    ...props
}: ContextMenuRadioItemProps) {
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

type ContextMenuSubTriggerProps =
    & Omit<
        ComponentProps<typeof MenuSubTriggerPrimitive>,
        "className" | "children"
    >
    & {
        className?: string;
        children?: ReactNode;
    };

function ContextMenuSubTrigger({
    className,
    children,
    ...props
}: ContextMenuSubTriggerProps) {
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

type ContextMenuSubContentProps =
    & Omit<ComponentProps<typeof MenuSubContentPrimitive>, "className">
    & { className?: string };

function ContextMenuSubContent({
    children,
    className,
    sideOffset = 4,
    ...props
}: ContextMenuSubContentProps) {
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
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuRadioGroup,
    ContextMenuRadioItem,
    ContextMenuSeparator,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
    MenuSub as ContextMenuSub,
};
