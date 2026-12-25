import type { ComponentProps } from "react";
import { Textarea as TextareaPrimitive } from "@ui-sdk/react/textarea";
import { cn } from "../../lib/utils.ts";

type TextareaProps =
    & Omit<
        ComponentProps<typeof TextareaPrimitive>,
        "placeholder" | "className"
    >
    & {
        placeholder?: string;
        className?: string;
    };

function Textarea({ className, ...props }: TextareaProps) {
    return (
        <TextareaPrimitive
            className={cn("cn-textarea", className)}
            {...props}
        />
    );
}

export { Textarea };
