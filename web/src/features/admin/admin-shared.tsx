import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Check, Copy, RefreshCw, Shield } from "lucide-react";
import type { AdminUserDto, AuditLogDto } from "@shared/contracts.ts";
import { errorMessage, useAppState } from "../../app/state.tsx";
import { api } from "../../lib/api.ts";
import {
    EmptyState,
    LoadingState,
} from "../../components/searcher/semantic.tsx";
import { DialogFooter } from "../../components/ui/dialog.tsx";
import { Button } from "../../components/ui/button.tsx";

export type AdminPillTone =
    | "neutral"
    | "accent"
    | "success"
    | "warning"
    | "danger";

const BASE_TIME_FORMAT: Intl.DateTimeFormatOptions = {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
};

const TIME_FORMATS: Record<
    "full" | "compact" | "recent",
    Intl.DateTimeFormatOptions
> = {
    full: { ...BASE_TIME_FORMAT, year: "numeric", second: "2-digit" },
    compact: { ...BASE_TIME_FORMAT, year: "numeric" },
    recent: BASE_TIME_FORMAT,
};

export function formatAdminTime(
    timestamp: number,
    style: "full" | "compact" | "recent" = "full",
): string {
    if (!timestamp) return "—";
    return new Date(timestamp).toLocaleString("zh-CN", TIME_FORMATS[style]);
}

export function formatAuditActor(
    log: AuditLogDto,
): { label: string; muted: boolean } {
    if (log.actorUsername) {
        return { label: `@${log.actorUsername}`, muted: false };
    }
    if (log.actorUserId) return { label: "已删除用户", muted: true };
    return { label: "系统", muted: true };
}

export function useCopyText(resetKey?: string) {
    const [copied, setCopied] = useState(false);
    const [copyError, setCopyError] = useState(false);

    useEffect(() => {
        if (resetKey === undefined) return;
        setCopied(false);
        setCopyError(false);
    }, [resetKey]);

    async function copy(text: string) {
        setCopyError(false);
        try {
            if (!navigator.clipboard) throw new Error("剪贴板不可用");
            await navigator.clipboard.writeText(text);
            setCopied(true);
            globalThis.setTimeout(() => setCopied(false), 1500);
        } catch {
            setCopied(false);
            setCopyError(true);
        }
    }

    return { copied, copyError, copy };
}

export function CopyButton({
    copied,
    label,
    onCopy,
}: {
    copied: boolean;
    label: string;
    onCopy: () => void;
}) {
    const Icon = copied ? Check : Copy;
    return (
        <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={copied ? `已复制${label}` : `复制${label}`}
            onClick={onCopy}
        >
            <Icon size="1em" className="icon-sm" aria-hidden="true" />
            <span>{copied ? "已复制" : "复制"}</span>
        </Button>
    );
}

export function AdminPill({
    tone,
    dot = false,
    role,
    children,
}: {
    tone: AdminPillTone;
    dot?: boolean;
    role?: string;
    children: ReactNode;
}) {
    return (
        <span className="admin-pill" data-tone={tone} role={role}>
            {dot && <span className="admin-pill-dot" aria-hidden="true" />}
            {children}
        </span>
    );
}

export function UserRolePill({ isAdmin }: { isAdmin: boolean }) {
    return isAdmin
        ? (
            <AdminPill tone="accent">
                <Shield
                    size="1em"
                    className="admin-pill-icon"
                    aria-hidden="true"
                />
                管理员
            </AdminPill>
        )
        : <AdminPill tone="neutral">普通用户</AdminPill>;
}

export function UserStatusPills({
    user,
    wrapped = true,
}: {
    user: AdminUserDto;
    wrapped?: boolean;
}) {
    const content = user.disabled
        ? <AdminPill tone="danger" dot>已禁用</AdminPill>
        : (
            <>
                <AdminPill tone="success" dot>正常</AdminPill>
                {user.mustChangePassword && (
                    <AdminPill tone="warning">待改密</AdminPill>
                )}
            </>
        );
    return wrapped
        ? <span className="admin-status-group">{content}</span>
        : content;
}

export function AdminRefreshButton({
    loading,
    onRefresh,
    iconClassName,
}: {
    loading: boolean;
    onRefresh: () => void;
    iconClassName?: string;
}) {
    return (
        <Button
            type="button"
            variant="outline"
            disabled={loading}
            onClick={onRefresh}
        >
            <RefreshCw
                size="1em"
                className={iconClassName ??
                    (loading ? "admin-spin" : undefined)}
                aria-hidden="true"
            />
            <span>{loading ? "刷新中…" : "刷新"}</span>
        </Button>
    );
}

export function FormDialogFooter({
    busy,
    submitDisabled,
    submitLabel,
    submitVariant = "default",
    onCancel,
}: {
    busy: boolean;
    submitDisabled: boolean;
    submitLabel: string;
    submitVariant?: "default" | "destructive";
    onCancel: () => void;
}) {
    return (
        <DialogFooter>
            <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onCancel}
            >
                取消
            </Button>
            <Button
                type="submit"
                variant={submitVariant}
                disabled={submitDisabled}
            >
                {submitLabel}
            </Button>
        </DialogFooter>
    );
}

export function InspectorRow({
    label,
    valueClassName,
    children,
}: {
    label: string;
    valueClassName?: string;
    children: ReactNode;
}) {
    return (
        <div className="admin-inspector-row">
            <dt>{label}</dt>
            <dd className={valueClassName}>{children}</dd>
        </div>
    );
}

export function AdminListStateCard({
    initialized,
    loading,
    error,
    empty,
    loadingLabel,
    errorTitle,
    emptyTitle,
    onRetry,
    emptyAction,
}: {
    initialized: boolean;
    loading: boolean;
    error: string;
    empty: boolean;
    loadingLabel: string;
    errorTitle: string;
    emptyTitle: string;
    onRetry: () => void;
    emptyAction?: ReactNode;
}) {
    if (!initialized && loading) {
        return (
            <div className="admin-surface admin-ua-state-card">
                <LoadingState>{loadingLabel}</LoadingState>
            </div>
        );
    }
    if (error && empty) {
        return (
            <div className="admin-surface admin-ua-state-card">
                <EmptyState
                    illustration="load-error"
                    title={errorTitle}
                    action={
                        <Button
                            type="button"
                            variant="outline"
                            onClick={onRetry}
                        >
                            重试
                        </Button>
                    }
                />
            </div>
        );
    }
    return (
        <div className="admin-surface admin-ua-state-card">
            <EmptyState
                illustration="no-results"
                title={emptyTitle}
                action={emptyAction}
            />
        </div>
    );
}

export function AdminOpsCard({
    headingId,
    title,
    description,
    icon,
    iconTone,
    badge,
    className,
    children,
}: {
    headingId: string;
    title: string;
    description?: string;
    icon?: ReactNode;
    iconTone?: "accent" | "neutral" | "danger";
    badge?: ReactNode;
    className?: string;
    children: ReactNode;
}) {
    return (
        <section
            className={className
                ? `admin-surface admin-ops-card ${className}`
                : "admin-surface admin-ops-card"}
            aria-labelledby={headingId}
        >
            <header className="admin-ops-card-head">
                <div className="admin-ops-card-head-main">
                    {icon && (
                        <span
                            className="admin-ops-icon-chip"
                            data-tone={iconTone}
                            aria-hidden="true"
                        >
                            {icon}
                        </span>
                    )}
                    <div className="admin-ops-card-titles">
                        <h3 id={headingId} className="admin-ops-card-title">
                            {title}
                        </h3>
                        {description && (
                            <p className="admin-ops-card-desc">{description}</p>
                        )}
                    </div>
                </div>
                {badge}
            </header>
            {children}
        </section>
    );
}

export function AdminOpsRow({
    title,
    labelFor,
    description,
    vertical = false,
    children,
}: {
    title: string;
    labelFor?: string;
    description?: string;
    vertical?: boolean;
    children: ReactNode;
}) {
    return (
        <div
            className={vertical
                ? "admin-ops-row admin-ops-row--vertical"
                : "admin-ops-row"}
        >
            <div className="admin-ops-row-label">
                {labelFor
                    ? (
                        <label
                            htmlFor={labelFor}
                            className="admin-ops-row-title"
                        >
                            {title}
                        </label>
                    )
                    : <span className="admin-ops-row-title">{title}</span>}
                {description && (
                    <span className="admin-ops-row-desc">{description}</span>
                )}
            </div>
            {children}
        </div>
    );
}

interface PaginatedResponse<T> {
    items: T[];
    page: number;
    total: number;
}

export function usePaginatedAdminList<T>({
    pageSize,
    buildUrl,
    deps,
}: {
    pageSize: number;
    buildUrl: (page: number, submittedSearch: string) => string;
    deps: readonly unknown[];
}) {
    const { user: currentUser } = useAppState();
    const [items, setItems] = useState<T[]>([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(false);
    const [initialized, setInitialized] = useState(false);
    const [error, setError] = useState("");
    const [search, setSearch] = useState("");
    const [submittedSearch, setSubmittedSearch] = useState("");

    async function load(
        targetPage = page,
        targetSearch = submittedSearch,
    ) {
        if (currentUser?.role !== "admin") return;
        setLoading(true);
        setError("");
        try {
            const res = await api<PaginatedResponse<T>>(
                buildUrl(targetPage, targetSearch),
            );
            setItems(res.items);
            setTotal(res.total);
            setPage(res.page);
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setLoading(false);
            setInitialized(true);
        }
    }

    useEffect(() => {
        if (currentUser?.role === "admin") {
            void load(page, submittedSearch);
        }
    }, [currentUser, page, submittedSearch, ...deps]);

    function handleSearchSubmit(event: FormEvent) {
        event.preventDefault();
        setPage(1);
        setSubmittedSearch(search);
    }

    function clearSearch() {
        setSearch("");
        setPage(1);
        setSubmittedSearch("");
    }

    function handleSearchValueChange(next: string) {
        if (next === "" && submittedSearch) {
            clearSearch();
            return;
        }
        setSearch(next);
    }

    return {
        currentUser,
        items,
        total,
        page,
        setPage,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        loading,
        initialized,
        error,
        setError,
        search,
        setSearch,
        submittedSearch,
        setSubmittedSearch,
        load,
        handleSearchSubmit,
        clearSearch,
        handleSearchValueChange,
    };
}
