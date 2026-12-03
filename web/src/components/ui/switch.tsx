import type { ComponentProps } from "react";
import { Switch as SwitchPrimitive, SwitchThumb } from "@ui-sdk/react/switch";
import { cn } from "../../lib/utils.ts";

type SwitchProps =
    & Omit<ComponentProps<typeof SwitchPrimitive>, "className">
    & {
        size?: "sm" | "default";
        className?: string;
    };

function Switch({ className, size = "default", ...props }: SwitchProps) {
    return (
        <SwitchPrimitive
            data-size={size}
            className={cn("switch", className)}
            {...props}
        >
            <SwitchThumb className="switch-thumb" />
        </SwitchPrimitive>
    );
}

export { Switch };
