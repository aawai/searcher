import type { ComponentProps } from "react";
import { Button as ButtonPrimitive } from "@ui-sdk/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils.ts";

const buttonVariants = cva(
    "button group/button inline-flex shrink-0 items-center justify-center outline-none disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 cursor-pointer",
    {
        variants: {
            variant: {
                default: "button--primary",
                outline: "button--subtle",
                destructive: "button--danger",
                ghost: "button--ghost",
                "ghost-danger": "button--ghost-danger",
                link: "button--link",
                content: "button--content",
            },
            size: {
                default: "",
                sm: "button--sm",
                icon: "button--icon",
            },
        },
        defaultVariants: {
            variant: "outline",
            size: "default",
        },
    },
);

export type ButtonProps =
    & Omit<ComponentProps<typeof ButtonPrimitive>, "className">
    & VariantProps<typeof buttonVariants>
    & { className?: string };

function Button({ className, variant, size, ...props }: ButtonProps) {
    return (
        <ButtonPrimitive
            className={cn(buttonVariants({ variant, size, className }))}
            {...props}
        />
    );
}

export { Button, buttonVariants };
