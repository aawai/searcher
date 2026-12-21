import {
    type ComponentProps,
    type ReactNode,
    type Ref,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import {
    Pagination as UiSdkPagination,
    PaginationItem as UiSdkPaginationItem,
    PaginationList as UiSdkPaginationList,
    PaginationNext as UiSdkPaginationNext,
    PaginationPrevious as UiSdkPaginationPrevious,
} from "@ui-sdk/react/pagination";
import {
    PasswordInput,
    PasswordInputControl,
    PasswordInputToggle,
} from "@ui-sdk/react/password-input";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import { Card } from "../ui/card.tsx";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { Eye, EyeOff, Search, X } from "lucide-react";
import { Table, TableCaption } from "../ui/table.tsx";
import { useWindowSurface } from "../ui/window-surface.tsx";
import { usePresence } from "../ui/presence.ts";
import { cn } from "../../lib/utils.ts";
import {
    Illustration,
    type IllustrationName,
    isIllustrationName,
} from "../illustrations/Illustration.tsx";

type SectionProps = ComponentProps<"section"> & {
    title?: string;
    description?: string;
    actions?: ReactNode;
    headingLevel?: 2 | 3;
};
export function SectionHeader(
    { title, description, actions, headingLevel = 2 }: {
        title: string;
        description?: string;
        actions?: ReactNode;
        headingLevel?: 2 | 3;
    },
) {
    const Heading = headingLevel === 3 ? "h3" : "h2";
    return (
        <header className="section-header">
            <div>
                <Heading>{title}</Heading>
                {description && <p>{description}</p>}
            </div>
            {actions && <ActionGroup>{actions}</ActionGroup>}
        </header>
    );
}
export function Section(
    {
        title,
        description,
        actions,
        headingLevel,
        className,
        children,
        ...props
    }: SectionProps,
) {
    return (
        <section className={cn("semantic-section", className)} {...props}>
            {title && (
                <SectionHeader
                    title={title}
                    description={description}
                    actions={actions}
                    headingLevel={headingLevel}
                />
            )}
            {children}
        </section>
    );
}
export function SettingsCard(
    { className, padded = false, ...props }: ComponentProps<"div"> & {
        padded?: boolean;
    },
) {
    return (
        <Card
            className={cn("settings-card", className)}
            data-padded={padded || undefined}
            {...props}
        />
    );
}
/**
 * One row of a grouped list. As a form row, `labelFor` makes the title the
 * field's `<label>` and `message` adds the field's hint or error as the row's
 * second line; pass `messageId` to the field's `aria-describedby`.
 */
export function SettingsRow(
    {
        title,
        description,
        labelFor,
        message,
        messageId,
        invalid = false,
        children,
        className,
        ...props
    }:
        & ComponentProps<"div">
        & {
            title: ReactNode;
            description?: ReactNode;
            labelFor?: string;
            message?: ReactNode;
            messageId?: string;
            invalid?: boolean;
        },
) {
    return (
        <div className={cn("settings-row", className)} {...props}>
            <div className="settings-row-label">
                {labelFor
                    ? (
                        <label
                            htmlFor={labelFor}
                            className="settings-row-title"
                        >
                            {title}
                        </label>
                    )
                    : <span className="settings-row-title">{title}</span>}
                {description && (
                    <div className="settings-row-desc">{description}</div>
                )}
            </div>
            <div className="settings-row-control">{children}</div>
            {message && (
                <div
                    id={messageId}
                    className="settings-row-message"
                    data-tone={invalid ? "danger" : undefined}
                >
                    {message}
                </div>
            )}
        </div>
    );
}
/**
 * Grouped list: optional heading above, rows inside one surface, optional
 * footnote below. The canonical unit for settings, account and admin forms.
 */
export function SettingsGroup(
    {
        title,
        footer,
        actions,
        headingLevel = 2,
        padded = false,
        className,
        children,
        ...props
    }: Omit<ComponentProps<"section">, "title"> & {
        title?: string;
        footer?: ReactNode;
        actions?: ReactNode;
        headingLevel?: 2 | 3;
        padded?: boolean;
    },
) {
    const Heading = headingLevel === 3 ? "h3" : "h2";
    return (
        <section className={cn("settings-group", className)} {...props}>
            {(title || actions) && (
                <header className="settings-group-header">
                    {title && (
                        <Heading className="settings-group-title">
                            {title}
                        </Heading>
                    )}
                    {actions && <ActionGroup>{actions}</ActionGroup>}
                </header>
            )}
            <SettingsCard padded={padded}>{children}</SettingsCard>
            {footer && <p className="settings-group-footer">{footer}</p>}
        </section>
    );
}
export function ActionGroup({ className, ...props }: ComponentProps<"div">) {
    return <div className={cn("action-group", className)} {...props} />;
}

/**
 * Vertical stack of standalone form fields with consistent spacing.
 */
export function FormFields({ className, ...props }: ComponentProps<"div">) {
    return (
        <div
            data-slot="form-fields"
            className={cn("form-fields", className)}
            {...props}
        />
    );
}

/**
 * Standalone form field: label above, full-width bordered control below,
 * optional trailing counter/accessory, and hint or error bound via `messageId`.
 */
export function FormField(
    {
        label,
        labelFor,
        labelEnd,
        hint,
        error,
        messageId,
        invalid,
        className,
        children,
        ...props
    }: ComponentProps<"div"> & {
        label: ReactNode;
        labelFor?: string;
        labelEnd?: ReactNode;
        hint?: ReactNode;
        error?: ReactNode;
        messageId?: string;
        invalid?: boolean;
    },
) {
    const isInvalid = invalid ?? Boolean(error);
    const message = error ?? hint;
    return (
        <div
            data-slot="form-field"
            className={cn("form-field", className)}
            {...props}
        >
            <div className="form-field-header">
                {labelFor
                    ? (
                        <label
                            htmlFor={labelFor}
                            className="form-field-label"
                        >
                            {label}
                        </label>
                    )
                    : <span className="form-field-label">{label}</span>}
                {labelEnd && <span className="form-field-end">{labelEnd}</span>}
            </div>
            {children}
            {message && (
                <div
                    id={messageId}
                    role={isInvalid ? "alert" : undefined}
                    className="form-field-message"
                    data-tone={isInvalid ? "danger" : undefined}
                >
                    {message}
                </div>
            )}
        </div>
    );
}
/**
 * `inline`: the empty state of a list that is itself an entry of that list,
 * start-aligned on the list's content line instead of a centred message.
 */
export function EmptyState(
    {
        title,
        description,
        action,
        illustration,
        illustrationSize,
        headingLevel = 2,
        density = "default",
        className,
        ...props
    }: Omit<ComponentProps<"div">, "title"> & {
        title?: string;
        description?: string;
        action?: ReactNode;
        illustration?: IllustrationName | ReactNode;
        illustrationSize?: "sm" | "md" | "lg";
        headingLevel?: 2 | 3;
        density?: "default" | "compact" | "inline";
    },
) {
    const Heading = headingLevel === 3 ? "h3" : "h2";
    const resolvedSize = illustrationSize ??
        (density === "compact" ? "sm" : "md");
    const illustrationNode = density !== "inline" && illustration
        ? (isIllustrationName(illustration)
            ? (
                <Illustration
                    name={illustration}
                    size={resolvedSize}
                />
            )
            : illustration)
        : null;
    return (
        <div
            data-slot="empty-state"
            className={cn("empty-state", className)}
            data-density={density}
            {...props}
        >
            {illustrationNode && (
                <div className="empty-state__illustration">
                    {illustrationNode}
                </div>
            )}
            {title && <Heading>{title}</Heading>}
            {description && <p>{description}</p>}
            {action && <ActionGroup>{action}</ActionGroup>}
        </div>
    );
}
/**
 * Transient feedback (floating banner, undo toast) is shown and hidden by its
 * owner. `open` lets it play its exit motion: while closing, the props of the
 * last open render stay on screen, inert, until the CSS exit settles.
 */
function useTransientPresence<P extends object>(open: boolean, props: P) {
    const presence = usePresence<HTMLDivElement>(open);
    const lastOpenProps = useRef(props);
    useLayoutEffect(() => {
        if (open) lastOpenProps.current = props;
    });
    return { ...presence, props: open ? props : lastOpenProps.current };
}
/**
 * `open={false}` removes the banner; a floating banner fades out first, so
 * owners keep it mounted and toggle `open` instead of rendering it conditionally.
 */
export function StatusBanner(
    { open = true, ...props }:
        & ComponentProps<"div">
        & {
            open?: boolean;
            tone?: "info" | "error" | "success" | "warning";
            presentation?: "inline" | "floating";
            density?: "default" | "compact";
        },
) {
    const surface = useWindowSurface();
    const presence = useTransientPresence(open, props);
    if (!presence.mounted) return null;
    const {
        tone = "info",
        presentation = "inline",
        density = "default",
        className,
        ...rest
    } = presence.props;
    const windowHost = presentation === "floating"
        ? surface?.overlayHost ?? null
        : null;
    const node = (
        <div
            role={tone === "error" ? "alert" : "status"}
            className={cn("status-banner", className)}
            data-tone={tone}
            data-presentation={presentation}
            data-density={density}
            data-window-toast={windowHost ? "" : undefined}
            {...rest}
            ref={presence.ref}
            data-ending-style={presence.ending ? "" : undefined}
            inert={presence.ending}
        />
    );
    return windowHost ? createPortal(node, windowHost) : node;
}
export function LoadingState(
    {
        children = "加载中…",
        density = "default",
        className,
        announce = true,
        delay = true,
        ...props
    }: ComponentProps<"div"> & {
        density?: "default" | "compact";
        announce?: boolean;
        delay?: boolean;
    },
) {
    return (
        <div
            data-slot="loading-state"
            className={cn("loading-state", className)}
            data-density={density}
            data-delayed-reveal={delay ? "true" : undefined}
            role={announce ? "status" : "presentation"}
            aria-live={announce ? "polite" : "off"}
            {...props}
        >
            {children}
        </div>
    );
}
type UndoToastProps = ComponentProps<"div"> & {
    /**
     * Owners keep the toast mounted and toggle `open`: closing fades a floating
     * toast out before it unmounts. Defaults to open for conditional rendering.
     */
    open?: boolean;
    message: ReactNode;
    onUndo: () => void;
    onClose?: () => void;
    placement?: "floating" | "inline";
    host?: HTMLElement | null;
    undoLabel?: string;
    undoDisabled?: boolean;
    actions?: ReactNode;
    onPauseChange?: (paused: boolean) => void;
};
export function UndoToast({ open = true, ...props }: UndoToastProps) {
    const presence = useTransientPresence(open, props);
    if (!presence.mounted) return null;
    return (
        <UndoToastLayer
            {...presence.props}
            ending={presence.ending}
            layerRef={presence.ref}
        />
    );
}
function UndoToastLayer(
    {
        ending,
        layerRef,
        message,
        onUndo,
        onClose,
        className,
        placement = "floating",
        host,
        undoLabel = "撤销",
        undoDisabled = false,
        actions,
        onPauseChange,
        ...props
    }: Omit<UndoToastProps, "open"> & {
        ending: boolean;
        layerRef: Ref<HTMLDivElement>;
    },
) {
    const pointerInside = useRef(false);
    const focusInside = useRef(false);
    const paused = useRef(false);
    const pauseChangeRef = useRef(onPauseChange);
    pauseChangeRef.current = onPauseChange;
    function updatePause() {
        const next = pointerInside.current || focusInside.current;
        if (next === paused.current) return;
        paused.current = next;
        pauseChangeRef.current?.(next);
    }
    const surface = useWindowSurface();
    const effectiveHost = host !== undefined
        ? host
        : placement === "floating"
        ? (surface?.overlayHost ?? null)
        : undefined;
    const inWindowHost = Boolean(
        placement === "floating" &&
            effectiveHost?.hasAttribute("data-window-overlays"),
    );
    const [container, setContainer] = useState<HTMLDivElement | null>(null);
    useLayoutEffect(() => {
        if (inWindowHost || effectiveHost === undefined) {
            setContainer(null);
            return;
        }
        const hostNode = effectiveHost ?? document.body;
        const wrapper = document.createElement("div");
        hostNode.append(wrapper);
        setContainer(wrapper);
        return () => {
            wrapper.remove();
        };
    }, [inWindowHost, effectiveHost]);
    const content = (
        <div
            {...props}
            ref={layerRef}
            className={cn("undo-toast", className)}
            data-toast-kind="undo"
            data-placement={placement}
            data-window-toast={inWindowHost ? "" : undefined}
            data-ending-style={ending ? "" : undefined}
            inert={ending}
            role="status"
            aria-live="polite"
            onPointerEnter={(event) => {
                if (event.pointerType === "touch") return;
                pointerInside.current = true;
                updatePause();
            }}
            onPointerLeave={(event) => {
                if (event.pointerType === "touch") return;
                pointerInside.current = false;
                updatePause();
            }}
            onFocusCapture={() => {
                focusInside.current = true;
                updatePause();
            }}
            onBlurCapture={(event) => {
                if (
                    event.currentTarget.contains(
                        event.relatedTarget as Node | null,
                    )
                ) return;
                focusInside.current = false;
                updatePause();
            }}
        >
            <span>{message}</span>
            <Button
                variant="ghost"
                data-toast-action="undo"
                disabled={undoDisabled}
                onClick={onUndo}
            >
                {undoLabel}
            </Button>
            {actions && <div className="undo-toast-actions">{actions}</div>}
            {onClose && (
                <Button
                    variant="ghost"
                    size="icon"
                    data-toast-action="close"
                    aria-label="关闭撤销提示"
                    onClick={onClose}
                >
                    <X size="1em" className="icon-md" />
                </Button>
            )}
        </div>
    );
    return inWindowHost && effectiveHost
        ? createPortal(content, effectiveHost)
        : container
        ? createPortal(content, container)
        : content;
}

export function WorkspaceToolbar(
    { className, ...props }: ComponentProps<"div">,
) {
    return <div className={cn("workspace-toolbar", className)} {...props} />;
}
export function LocalNavigation(
    { items, label, compact = false, className, ...props }:
        & Omit<ComponentProps<"nav">, "children">
        & {
            items: { label: string; to: string }[];
            label: string;
            compact?: boolean;
        },
) {
    const location = useLocation();
    const navigationRef = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const navigation = navigationRef.current;
        if (!compact || !navigation) return;
        const active = navigation.querySelector<HTMLElement>(
            "[aria-current=page]",
        );
        // A clipped side fades, so tabs cut at the edge read as scrollable.
        const markEdges = () => {
            const end = navigation.scrollWidth - navigation.clientWidth;
            navigation.toggleAttribute(
                "data-overflow-start",
                navigation.scrollLeft > 1,
            );
            navigation.toggleAttribute(
                "data-overflow-end",
                navigation.scrollLeft < end - 1,
            );
        };
        const revealActive = () => {
            if (active) {
                const bounds = navigation.getBoundingClientRect();
                const item = active.getBoundingClientRect();
                if (item.left < bounds.left) {
                    navigation.scrollLeft += item.left - bounds.left;
                } else if (item.right > bounds.right) {
                    navigation.scrollLeft += item.right - bounds.right;
                }
            }
            markEdges();
        };
        revealActive();
        const observer = new ResizeObserver(revealActive);
        observer.observe(navigation);
        for (const link of navigation.children) observer.observe(link);
        navigation.addEventListener("scroll", markEdges, { passive: true });
        return () => {
            observer.disconnect();
            navigation.removeEventListener("scroll", markEdges);
        };
    }, [compact, location.pathname]);
    return (
        <nav
            ref={navigationRef}
            className={cn("local-navigation", className)}
            data-compact={compact || undefined}
            aria-label={label}
            {...props}
        >
            {items.map((item) => (
                <Link
                    key={item.to}
                    to={item.to}
                    replace
                    aria-current={location.pathname === item.to
                        ? "page"
                        : undefined}
                >
                    {item.label}
                </Link>
            ))}
        </nav>
    );
}
export function ManagementTable(
    { children, caption, className, ...props }: ComponentProps<"div"> & {
        caption?: string;
    },
) {
    return (
        <div className={cn("management-table", className)} {...props}>
            <Table>
                {caption && (
                    <TableCaption className="sr-only">{caption}</TableCaption>
                )}
                {children}
            </Table>
        </div>
    );
}
/**
 * Footer of a paged management list: the total on the start side, page
 * buttons on the end side only when there is more than one page.
 */
export function Pagination(
    {
        total,
        page,
        pageCount,
        busy = false,
        onPageChange,
        label,
        className,
        ...props
    }: Omit<ComponentProps<"nav">, "children"> & {
        /** Already worded total, e.g. "共 6 位". */
        total: string;
        page: number;
        pageCount: number;
        busy?: boolean;
        onPageChange: (page: number) => void;
        label: string;
    },
) {
    const paged = pageCount > 1;
    const safePageCount = Math.max(1, pageCount);
    const renderStepButton: ComponentProps<
        typeof UiSdkPaginationPrevious
    >["render"] = (stepProps, state) => (
        <Button
            type="button"
            variant="outline"
            size="sm"
            {...stepProps}
            disabled={busy || state.disabled}
        />
    );
    return (
        <UiSdkPagination
            className={cn("pagination", className)}
            aria-label={label}
            page={Math.min(Math.max(1, page), safePageCount)}
            pageCount={safePageCount}
            disabled={busy}
            onPageChange={(nextPage) => onPageChange(nextPage)}
            {...props}
        >
            <span>
                {paged ? `${total} · 第 ${page} / ${pageCount} 页` : total}
            </span>
            {paged && (
                <UiSdkPaginationList className="action-group pagination-list">
                    <UiSdkPaginationItem>
                        <UiSdkPaginationPrevious render={renderStepButton}>
                            上一页
                        </UiSdkPaginationPrevious>
                    </UiSdkPaginationItem>
                    <UiSdkPaginationItem>
                        <UiSdkPaginationNext render={renderStepButton}>
                            下一页
                        </UiSdkPaginationNext>
                    </UiSdkPaginationItem>
                </UiSdkPaginationList>
            )}
        </UiSdkPagination>
    );
}
export type SearchFieldProps =
    & Omit<
        ComponentProps<typeof Input>,
        "type" | "variant" | "value" | "onChange"
    >
    & {
        value: string;
        onValueChange: (value: string) => void;
        clearLabel?: string;
        wrapperClassName?: string;
        inputRef?: Ref<HTMLInputElement>;
    };

export function SearchField({
    value,
    onValueChange,
    clearLabel = "清除搜索",
    wrapperClassName,
    className,
    disabled = false,
    inputRef,
    ref,
    ...props
}: SearchFieldProps) {
    const ownRef = useRef<HTMLInputElement | null>(null);
    const assignRef = (
        target: Ref<HTMLInputElement> | undefined,
        node: HTMLInputElement | null,
    ) => {
        if (typeof target === "function") target(node);
        else if (target) {
            (target as { current: HTMLInputElement | null }).current = node;
        }
    };
    const setRef = (node: HTMLInputElement | null) => {
        ownRef.current = node;
        assignRef(inputRef, node);
        assignRef(ref, node);
    };
    return (
        <div className={cn("search-field", wrapperClassName)}>
            <Search
                size="1em"
                className="icon-md search-field-icon"
                aria-hidden="true"
            />
            <Input
                ref={setRef}
                type="search"
                variant="search"
                className={cn("search-field-input", className)}
                value={value}
                onChange={(event) => onValueChange(event.target.value)}
                disabled={disabled}
                {...props}
            />
            {Boolean(value) && !disabled && (
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="search-field-clear"
                    onClick={() => {
                        onValueChange("");
                        ownRef.current?.focus();
                    }}
                    aria-label={clearLabel}
                >
                    <X size="1em" className="icon-sm" aria-hidden="true" />
                </Button>
            )}
        </div>
    );
}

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
                        <Icon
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

export {
    type PresetSliderStage,
    SettingsPresetSlider,
    type SettingsPresetSliderProps,
} from "./SettingsPresetSlider.tsx";
