import type { ComponentProps } from "react";
import { Separator as SeparatorPrimitive } from "@ui-sdk/react/separator";
import { cn } from "../../lib/utils.ts";

type SeparatorProps =
    & Omit<ComponentProps<typeof SeparatorPrimitive>, "className">
    & {
        className?: string;
    };

function Separator({
    className,
    orientation = "horizontal",
    ...props
}: SeparatorProps) {
    return (
        <SeparatorPrimitive
            orientation={orientation}
            className={cn("separator", className)}
            {...props}
        />
    );
}

export { Separator };
