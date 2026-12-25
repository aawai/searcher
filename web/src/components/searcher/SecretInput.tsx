import { type ComponentProps, useState } from "react";
import {
    PasswordInput,
    PasswordInputControl,
    PasswordInputToggle,
} from "@ui-sdk/react/password-input";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "../ui/button.tsx";
import { ChromeIcon } from "../ui/retro-pixel-icons.tsx";
import type { Input } from "../ui/input.tsx";
import { cn } from "../../lib/utils.ts";

export type SecretInputProps =
    & Omit<ComponentProps<typeof Input>, "type">
    & {
        showLabel?: string;
        hideLabel?: string;
        defaultVisible?: boolean;
        wrapperClassName?: string;
        toggleClassName?: string;
    };

export function SecretInput({
    showLabel = "显示密码",
    hideLabel = "隐藏密码",
    defaultVisible = false,
    wrapperClassName,
    toggleClassName,
    className,
    disabled,
    readOnly,
    required,
    name,
    form,
    autoComplete,
    value,
    defaultValue,
    ...props
}: SecretInputProps) {
    const [visible, setVisible] = useState(defaultVisible);
    const stringValue = typeof value === "string" ? value : undefined;
    const stringDefaultValue = typeof defaultValue === "string"
        ? defaultValue
        : undefined;
    return (
        <PasswordInput
            className={cn("secret-field", wrapperClassName)}
            visible={visible}
            onVisibleChange={(next) => setVisible(next)}
            disabled={disabled}
            readOnly={readOnly}
            required={required}
            name={name}
            form={form}
            autoComplete={autoComplete}
            value={stringValue}
            defaultValue={stringDefaultValue}
        >
            <PasswordInputControl
                data-agent-secret=""
                className={cn("cn-input secret-field-input", className)}
                {...props}
            />
            <PasswordInputToggle
                aria-label={visible ? hideLabel : showLabel}
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className={cn("secret-field-toggle", toggleClassName)}
                    />
                }
            >
                {(state) => {
                    const Icon = state.visible ? EyeOff : Eye;
                    return (
                        <ChromeIcon
                            name={state.visible ? "eye-off" : "eye"}
                            fallback={Icon}
                            size="1em"
                            className="icon-md"
                            aria-hidden="true"
                        />
                    );
                }}
            </PasswordInputToggle>
        </PasswordInput>
    );
}
