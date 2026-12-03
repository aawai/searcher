import type { ComponentProps, ReactNode } from "react";
import {
    Radio as RadioPrimitive,
    RadioGroup as RadioGroupPrimitive,
    RadioIndicator,
} from "@ui-sdk/react/radio";
import { cn } from "../../lib/utils.ts";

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
    ...props
}: RadioGroupProps<T>) {
    return (
        <RadioGroupPrimitive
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
