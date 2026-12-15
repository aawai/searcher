import type { ComponentProps } from "react";
import {
    Checkbox as CheckboxPrimitive,
    CheckboxIndicator,
} from "@ui-sdk/react/checkbox";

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
                <svg
                    viewBox="0 0 16 16"
                    width="1em"
                    height="1em"
                    fill="none"
                    aria-hidden="true"
                    className="icon-sm checkbox-check-svg"
                >
                    <path
                        className="checkbox-check-path"
                        d={indeterminate
                            ? "M3.5 8H12.5"
                            : "M3.25 8.4L6.45 11.6L12.75 4.75"}
                        pathLength={1}
                        stroke="currentColor"
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                </svg>
            </CheckboxIndicator>
        </CheckboxPrimitive>
    );
}

export { Checkbox };
