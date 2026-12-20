import { type ComponentProps, useRef } from "react";
import {
    Tabs as TabsPrimitive,
    TabsList as TabsListPrimitive,
    TabsPanel,
    TabsTab,
} from "@ui-sdk/react/tabs";
import { cn } from "../../lib/utils.ts";
import { useSlidingIndicator } from "./use-sliding-indicator.ts";

type TabsChangeDetails = Parameters<
    NonNullable<ComponentProps<typeof TabsPrimitive>["onValueChange"]>
>[1];

type TabsProps<T extends string = string> =
    & Omit<
        ComponentProps<typeof TabsPrimitive<T>>,
        "className" | "onValueChange"
    >
    & {
        className?: string;
        onValueChange?: (
            value: T,
            details: TabsChangeDetails,
        ) => void;
    };

function Tabs<T extends string = string>({
    className,
    orientation = "horizontal",
    onValueChange,
    ...props
}: TabsProps<T>) {
    return (
        <TabsPrimitive
            orientation={orientation}
            className={cn(
                "flex gap-2 data-[orientation=horizontal]:flex-col data-[orientation=vertical]:flex-row",
                className,
            )}
            onValueChange={onValueChange
                ? (next, details) => {
                    if (next !== null) onValueChange(next, details);
                }
                : undefined}
            {...props}
        />
    );
}

type TabsListProps =
    & Omit<ComponentProps<typeof TabsListPrimitive>, "className">
    & {
        variant?: "default" | "line";
        className?: string;
    };

function TabsList({
    className,
    variant = "default",
    ref,
    ...props
}: TabsListProps) {
    const listRef = useRef<HTMLDivElement | null>(null);
    useSlidingIndicator(
        listRef,
        '[data-slot="tabs-tab"][data-selected]',
        true,
    );
    const setRef = (node: HTMLDivElement | null) => {
        listRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref && "current" in ref) {
            (ref as { current: HTMLDivElement | null }).current = node;
        }
    };
    return (
        <TabsListPrimitive
            ref={setRef}
            data-variant={variant}
            className={className}
            {...props}
        />
    );
}

type TabsTriggerProps =
    & Omit<ComponentProps<typeof TabsTab>, "className">
    & { className?: string };

function TabsTrigger({ className, ...props }: TabsTriggerProps) {
    return <TabsTab className={className} {...props} />;
}

type TabsContentProps =
    & Omit<ComponentProps<typeof TabsPanel>, "className">
    & { className?: string };

function TabsContent({ className, ...props }: TabsContentProps) {
    return (
        <TabsPanel
            className={cn("flex-1 outline-none", className)}
            {...props}
        />
    );
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
