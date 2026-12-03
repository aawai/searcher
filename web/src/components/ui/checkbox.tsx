import type { ComponentProps } from "react";
import {
    Checkbox as CheckboxPrimitive,
    CheckboxIndicator,
} from "@ui-sdk/react/checkbox";
import { Check } from "lucide-react";

type CheckboxChangeDetails = Parameters<
    NonNullable<ComponentProps<typeof CheckboxPrimitive>["onCheckedChange"]>
>[1];

type CheckboxProps =
    & Omit<
        ComponentProps<typeof CheckboxPrimitive>,
        "className" | "onCheckedChange"
    >
    & {
        className?: string;
        indeterminate?: boolean;
        onCheckedChange?: (
            checked: boolean,
            details: CheckboxChangeDetails,
        ) => void;
    };

function Checkbox({
    className,
    checked,
    indeterminate,
    onCheckedChange,
    ...props
}: CheckboxProps) {
    return (
        <CheckboxPrimitive
            checked={indeterminate ? "indeterminate" : checked}
            onCheckedChange={onCheckedChange
                ? (next, details) => onCheckedChange(next === true, details)
                : undefined}
            className={className}
            {...props}
        >
            <CheckboxIndicator>
                <Check size="1em" className="icon-sm" />
            </CheckboxIndicator>
        </CheckboxPrimitive>
    );
}

export { Checkbox };
