import { type ComponentProps, type ReactNode, useRef } from "react";
import {
    Radio as RadioPrimitive,
    RadioGroup as RadioGroupPrimitive,
    RadioIndicator,
} from "@ui-sdk/react/radio";
import { cn } from "../../lib/utils.ts";
import { useSlidingIndicator } from "./use-sliding-indicator.ts";

export type RadioGroupVariant =
    | "default"
    | "rows"
    | "swatch"
    | "segmented";

type RadioGroupChangeDetails = Parameters<
    NonNullable<ComponentProps<typeof RadioGroupPrimitive>["onValueChange"]>
>[1];

export type RadioGroupProps<T extends string = string> =
    & Omit<
        ComponentProps<typeof RadioGroupPrimitive<T>>,
        "className" | "onValueChange"
    >
    & {
        variant?: RadioGroupVariant;
        className?: string;
        onValueChange?: (
            value: T,
            details: RadioGroupChangeDetails,
        ) => void;
    };

function RadioGroup<T extends string = string>({
    className,
    variant = "default",
    onValueChange,
    ref,
    ...props
}: RadioGroupProps<T>) {
    const groupRef = useRef<HTMLDivElement | null>(null);
    const segmented = variant === "segmented";
    useSlidingIndicator(
        groupRef,
        ".radio-item[data-checked]",
        segmented,
        [props.value],
    );
    const setRef = (node: HTMLDivElement | null) => {
        groupRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref && "current" in ref) {
            (ref as { current: HTMLDivElement | null }).current = node;
        }
    };
    return (
        <RadioGroupPrimitive
            ref={setRef}
            data-variant={variant}
            className={cn("radio-group", className)}
            onValueChange={onValueChange
                ? (next, details) => {
                    if (next !== null) onValueChange(next, details);
                }
                : undefined}
            {...props}
        />
    );
}

type RadioGroupItemProps =
    & Omit<ComponentProps<typeof RadioPrimitive>, "className" | "children">
    & {
        className?: string;
        children?: ReactNode;
    };

function RadioGroupItem({
    className,
    children,
    ...props
}: RadioGroupItemProps) {
    return (
        <RadioPrimitive
            className={cn("radio-item", className)}
            {...props}
        >
            <span className="radio-circle" aria-hidden="true">
                <RadioIndicator className="radio-indicator" />
            </span>
            {children}
        </RadioPrimitive>
    );
}

export { RadioGroup, RadioGroupItem };
