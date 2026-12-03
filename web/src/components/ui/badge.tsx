import {
    cloneElement,
    type ComponentProps,
    isValidElement,
    type ReactElement,
    type ReactNode,
} from "react";
import { cn } from "../../lib/utils.ts";

type BadgeVariant =
    | "default"
    | "secondary"
    | "destructive";

type BadgeRenderProps = ComponentProps<"span"> & {
    "data-slot"?: string;
    "data-variant"?: BadgeVariant;
};

type BadgeProps = Omit<ComponentProps<"span">, "children"> & {
    children?: ReactNode;
    variant?: BadgeVariant;
    render?:
        | ReactElement<Record<string, unknown>>
        | ((props: BadgeRenderProps) => ReactNode);
};

function Badge({
    className,
    variant = "default",
    render,
    children,
    ...props
}: BadgeProps) {
    const mergedProps: BadgeRenderProps = {
        ...props,
        className,
        "data-slot": "badge",
        "data-variant": variant,
        children,
    };

    if (typeof render === "function") {
        return render(mergedProps);
    }

    if (isValidElement(render)) {
        const elementProps = render.props;
        const elementClassName = typeof elementProps.className === "string"
            ? elementProps.className
            : undefined;
        const elementStyle = typeof elementProps.style === "object" &&
                elementProps.style !== null
            ? (elementProps.style as React.CSSProperties)
            : undefined;
        return cloneElement(render, {
            ...mergedProps,
            ...elementProps,
            className: cn(className, elementClassName),
            style: props.style || elementStyle
                ? { ...props.style, ...elementStyle }
                : undefined,
            children: elementProps.children ?? children,
        });
    }

    return <span {...mergedProps} />;
}

export { Badge };
