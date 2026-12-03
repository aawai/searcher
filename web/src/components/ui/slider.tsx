import type { ComponentProps } from "react";
import {
    Slider as SliderPrimitive,
    SliderControl,
    SliderIndicator,
    SliderThumb,
    SliderTrack,
} from "@ui-sdk/react/slider";
import { cn } from "../../lib/utils.ts";

export type SliderProps<
    Value extends number | number[] = number | number[],
> =
    & Omit<ComponentProps<typeof SliderPrimitive<Value>>, "className">
    & {
        className?: string;
    };

function Slider<Value extends number | number[] = number | number[]>({
    className,
    defaultValue,
    value,
    min = 0,
    max = 100,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledby,
    "aria-describedby": ariaDescribedby,
    ...props
}: SliderProps<Value>) {
    const thumbCount = Array.isArray(value)
        ? value.length
        : value !== undefined
        ? 1
        : Array.isArray(defaultValue)
        ? defaultValue.length
        : 1;

    return (
        <SliderPrimitive
            defaultValue={defaultValue}
            value={value}
            min={min}
            max={max}
            className={cn("slider", className)}
            {...props}
        >
            <SliderControl className="slider-control">
                <SliderTrack className="slider-track">
                    <SliderIndicator className="slider-range" />
                    {Array.from(
                        { length: thumbCount },
                        (_, index) => {
                            const thumbLabel = thumbCount > 1 && ariaLabel
                                ? `${ariaLabel}（${
                                    index === 0
                                        ? "最小值"
                                        : index === 1
                                        ? "最大值"
                                        : index + 1
                                }）`
                                : ariaLabel;
                            return (
                                <SliderThumb
                                    key={index}
                                    index={index}
                                    className="slider-thumb"
                                    aria-label={thumbLabel}
                                    aria-labelledby={ariaLabelledby}
                                    aria-describedby={ariaDescribedby}
                                />
                            );
                        },
                    )}
                </SliderTrack>
            </SliderControl>
        </SliderPrimitive>
    );
}

export { Slider };
