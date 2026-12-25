import type { ComponentProps } from "react";
import { Input as InputPrimitive } from "@ui-sdk/react/input";
import { cn } from "../../lib/utils.ts";

type InputProps =
    & Omit<
        ComponentProps<typeof InputPrimitive>,
        "placeholder" | "className" | "value" | "defaultValue"
    >
    & {
        placeholder?: string;
        variant?: "default" | "search";
        className?: string;
        value?: string | number;
        defaultValue?: string | number;
    };

function Input({
    className,
    type,
    variant = "default",
    value,
    defaultValue,
    ...props
}: InputProps) {
    return (
        <InputPrimitive
            type={type}
            value={typeof value === "number" ? String(value) : value}
            defaultValue={typeof defaultValue === "number"
                ? String(defaultValue)
                : defaultValue}
            data-variant={variant === "search" ? "search" : undefined}
            className={cn("cn-input", className)}
            {...props}
        />
    );
}

export { Input };
