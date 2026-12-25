import { type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
    ChevronRight,
    FileClock,
    Layers,
    type LucideIcon,
    Sparkles,
    Users,
} from "lucide-react";
import type { AuditLogDto, ThemeId } from "@shared/contracts.ts";
import { SEARCH_ENGINES } from "@shared/engines.ts";
import { routes } from "./routes.ts";
import { THEME_LABELS } from "../design-system/theme.ts";
import {
    type AnyRetroPixelIconName,
    ChromeIcon,
} from "../components/ui/retro-pixel-icons.tsx";
import { Button } from "../components/ui/button.tsx";
import {
    EmptyState,
    LoadingState,
    StatusBanner,
} from "../components/searcher/semantic.tsx";
import {
    AdminPill,
    type AdminPillTone,
    AdminRefreshButton,
    formatAdminTime,
    formatAuditActor,
} from "../features/admin/admin-shared.tsx";
import { AdminPanelHeader } from "./AdminShell.tsx";
import { describeAuditAction, describeAuditTarget } from "./admin-audit.ts";
import { api } from "../lib/api.ts";
import { errorMessage } from "./state.tsx";
import "./admin.css";

export interface SystemSettingsDto {
    auditRetentionDays: number;
    allowRegistration: boolean;
    defaultEngine: "google" | "bing" | "baidu" | "duckduckgo";
    defaultTheme: ThemeId;
    defaultSearchTarget: "same" | "new";
}

export interface SystemOverviewDto {
    totalUsers: number;
    activeUsers: number;
    disabledUsers: number;
    totalWebApps: number;
    totalDocuments: number;
    totalAiProviders: number;
    totalAiModels: number;
    totalAuditLogs: number;
    settings: SystemSettingsDto;
}

const ENGINE_LABELS: Readonly<
    Record<SystemSettingsDto["defaultEngine"], string>
> = Object.fromEntries(
    SEARCH_ENGINES.map((engine) => [engine.id, engine.label]),
) as Record<SystemSettingsDto["defaultEngine"], string>;

function activityTone(action: string, danger: boolean): AdminPillTone {
    if (danger) return "danger";
    if (action.startsWith("ai.")) return "accent";
    if (action === "admin.user.disable") return "warning";
    if (action === "admin.user.enable" || action === "admin.backup.create") {
        return "success";
    }
    return "neutral";
}

/** Admin tabs replace the history entry like the sidebar navigation does. */
function DrillLink({
    to,
    label,
    accessibleLabel,
    replace = false,
}: {
    to: string;
    label: string;
    accessibleLabel: string;
    replace?: boolean;
}) {
    return (
        <Button
            variant="ghost"
            size="sm"
            className="admin-kpi-link -me-2 text-[var(--muted)]"
            aria-label={accessibleLabel}
            render={<Link to={to} replace={replace} />}
        >
            <span>{label}</span>
            <ChromeIcon
                name="chevron-right"
                fallback={ChevronRight}
                size="1em"
                className="icon-sm"
                aria-hidden="true"
            />
        </Button>
    );
}

function KpiCard({
    icon: Icon,
    pixelName,
    iconTone,
    label,
    action,
    children,
}: {
    icon: LucideIcon;
    pixelName: AnyRetroPixelIconName;
    iconTone: "accent" | "neutral";
    label: string;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <article className="admin-kpi-card ui-surface-card grid gap-2 p-4 min-w-0">
            <div className="admin-kpi-head flex items-center justify-between gap-2">
                <div className="admin-kpi-title-group inline-flex items-center gap-2 min-w-0">
                    <span
                        className="admin-kpi-icon inline-flex items-center justify-center shrink-0"
                        data-tone={iconTone}
                        aria-hidden="true"
                    >
                        <ChromeIcon
                            name={pixelName}
                            fallback={Icon}
                            size="1em"
                            className="icon-sm"
                        />
                    </span>
                    <span className="admin-kpi-label font-medium text-[var(--muted)] whitespace-nowrap">{label}</span>
                </div>
                {action}
            </div>
            {children}
        </article>
    );
}

export function AdminOverview() {
    const [overview, setOverview] = useState<SystemOverviewDto | null>(null);
    const [recentLogs, setRecentLogs] = useState<AuditLogDto[]>([]);
    const [recentError, setRecentError] = useState("");
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    async function loadOverview() {
        setLoading(true);
        setError("");
        setRecentError("");
        try {
            const [overviewRes, auditRes] = await Promise.allSettled([
                api<SystemOverviewDto>("/api/admin/system/overview"),
                api<{ items: AuditLogDto[] }>("/api/admin/audit-logs?limit=5"),
            ]);
            if (overviewRes.status === "fulfilled") {
                setOverview(overviewRes.value);
            } else {
                setError(errorMessage(overviewRes.reason));
            }
            if (auditRes.status === "fulfilled") {
                setRecentLogs(auditRes.value.items);
            } else {
                setRecentError(errorMessage(auditRes.reason));
            }
        } finally {
            setLoading(false);
        }
    }

    useEffect(() => {
        void loadOverview();
    }, []);

    const refreshButton = (
        <AdminRefreshButton
            loading={loading}
            onRefresh={() => void loadOverview()}
            iconClassName={loading ? "icon-sm animate-spin" : "icon-sm"}
        />
    );

    if (!overview) {
        return (
            <div className="semantic-section">
                <AdminPanelHeader title="概览" actions={refreshButton} />
                {loading
                    ? <LoadingState>加载中…</LoadingState>
                    : (
                        <EmptyState
                            illustration="load-error"
                            title="加载失败"
                            description={error}
                            action={
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => void loadOverview()}
                                >
                                    重试
                                </Button>
                            }
                        />
                    )}
            </div>
        );
    }

    const activeRatio = overview.totalUsers > 0
        ? Math.round((overview.activeUsers / overview.totalUsers) * 100)
        : 0;
    const disabledRatio = overview.totalUsers > 0
        ? Math.max(0, 100 - activeRatio)
        : 0;
    const { settings } = overview;

    const policyRows: { label: string; value: ReactNode }[] = [
        {
            label: "访客注册",
            value: (
                <AdminPill
                    tone={settings.allowRegistration ? "success" : "neutral"}
                    dot
                >
                    {settings.allowRegistration ? "开放注册" : "仅管理员"}
                </AdminPill>
            ),
        },
        { label: "审计保留", value: `${settings.auditRetentionDays} 天` },
        { label: "默认搜索引擎", value: ENGINE_LABELS[settings.defaultEngine] },
        { label: "默认主题", value: THEME_LABELS[settings.defaultTheme] },
        {
            label: "打开方式",
            value: settings.defaultSearchTarget === "new"
                ? "新标签页"
                : "当前标签页",
        },
    ];

    return (
        <div className="semantic-section">
            <AdminPanelHeader title="概览" actions={refreshButton} />
            {error && (
                <StatusBanner tone="error" density="compact">
                    {error}
                </StatusBanner>
            )}

            <div className="admin-kpi-grid grid gap-3 mb-5">
                <KpiCard
                    icon={Users}
                    pixelName="users"
                    iconTone="accent"
                    label="用户"
                    action={
                        <DrillLink
                            to={routes.admin("users")}
                            replace
                            label="管理"
                            accessibleLabel="管理用户"
                        />
                    }
                >
                    <div className="admin-kpi-metric flex items-baseline min-h-[2.125rem] min-w-0">
                        <div className="admin-kpi-value font-semibold tabular-nums text-[var(--foreground)]">
                            {overview.totalUsers}
                        </div>
                    </div>
                    <div className="admin-kpi-footer flex flex-col justify-end gap-1">
                        <div className="admin-kpi-bar flex w-full rounded-[var(--radius-pill)] overflow-hidden" aria-hidden="true">
                            {activeRatio > 0 && (
                                <span
                                    className="admin-kpi-bar-active block h-full"
                                    style={{ width: `${activeRatio}%` }}
                                />
                            )}
                            {disabledRatio > 0 && (
                                <span
                                    className="admin-kpi-bar-disabled block h-full"
                                    style={{ width: `${disabledRatio}%` }}
                                />
                            )}
                        </div>
                        <div className="admin-kpi-sub text-[var(--muted)] tabular-nums">
                            活跃 {overview.activeUsers} · 禁用{" "}
                            {overview.disabledUsers}
                        </div>
                    </div>
                </KpiCard>

                <KpiCard icon={Layers} pixelName="layers" iconTone="neutral" label="工作区内容">
                    <div className="admin-kpi-metric flex items-baseline min-h-[2.125rem] min-w-0">
                        <div className="admin-kpi-dual flex items-baseline gap-3 min-w-0">
                            <div className="admin-kpi-dual-item inline-flex items-baseline gap-1 min-w-0">
                                <span className="admin-kpi-dual-value font-semibold tabular-nums text-[var(--foreground)]">
                                    {overview.totalWebApps}
                                </span>
                                <span className="admin-kpi-dual-label text-[var(--muted)]">
                                    应用
                                </span>
                            </div>
                            <span
                                className="admin-kpi-dual-divider self-center w-px h-[18px] bg-[var(--border)] shrink-0"
                                aria-hidden="true"
                            />
                            <div className="admin-kpi-dual-item inline-flex items-baseline gap-1 min-w-0">
                                <span className="admin-kpi-dual-value font-semibold tabular-nums text-[var(--foreground)]">
                                    {overview.totalDocuments}
                                </span>
                                <span className="admin-kpi-dual-label text-[var(--muted)]">
                                    文档
                                </span>
                            </div>
                        </div>
                    </div>
                    <div className="admin-kpi-footer flex flex-col justify-end gap-1">
                        <div className="admin-kpi-sub text-[var(--muted)] tabular-nums">
                            共 {overview.totalWebApps + overview.totalDocuments}
                            {" "}
                            项内容
                        </div>
                    </div>
                </KpiCard>

                <KpiCard
                    icon={Sparkles}
                    pixelName="sparkles"
                    iconTone="accent"
                    label="AI 服务"
                    action={
                        <DrillLink
                            to={routes.settings("ai")}
                            label="配置"
                            accessibleLabel="配置 AI 服务商"
                        />
                    }
                >
                    <div className="admin-kpi-metric flex items-baseline min-h-[2.125rem] min-w-0">
                        <div className="admin-kpi-value-row flex items-baseline gap-1 min-w-0">
                            <span className="admin-kpi-value font-semibold tabular-nums text-[var(--foreground)]">
                                {overview.totalAiProviders}
                            </span>
                            <span className="admin-kpi-unit font-medium text-[var(--muted)]">服务商</span>
                        </div>
                    </div>
                    <div className="admin-kpi-footer flex flex-col justify-end gap-1">
                        <div className="admin-kpi-sub text-[var(--muted)] tabular-nums">
                            已配置 {overview.totalAiModels} 个模型
                        </div>
                    </div>
                </KpiCard>

                <KpiCard
                    icon={FileClock}
                    pixelName="clock"
                    iconTone="neutral"
                    label="审计日志"
                    action={
                        <DrillLink
                            to={routes.admin("audit")}
                            replace
                            label="查看"
                            accessibleLabel="查看审计日志"
                        />
                    }
                >
                    <div className="admin-kpi-metric flex items-baseline min-h-[2.125rem] min-w-0">
                        <div className="admin-kpi-value font-semibold tabular-nums text-[var(--foreground)]">
                            {overview.totalAuditLogs}
                        </div>
                    </div>
                    <div className="admin-kpi-footer flex flex-col justify-end gap-1">
                        <div className="admin-kpi-sub text-[var(--muted)] tabular-nums">
                            保留 {settings.auditRetentionDays} 天
                        </div>
                    </div>
                </KpiCard>
            </div>

            <div className="admin-overview-split grid gap-4 items-start">
                <section className="admin-surface ui-surface-card min-w-0">
                    <header className="admin-surface-header flex items-center justify-between gap-3 px-4 py-3 min-w-0">
                        <div className="admin-surface-heading flex flex-col gap-[var(--space-half)] min-w-0">
                            <h3 className="admin-surface-title m-0 font-semibold text-[var(--foreground)]">
                                最近操作
                            </h3>
                        </div>
                        <DrillLink
                            to={routes.admin("audit")}
                            replace
                            label="全部记录"
                            accessibleLabel="查看全部审计记录"
                        />
                    </header>

                    {recentError
                        ? (
                            <div className="admin-surface-body p-4 min-w-0">
                                <StatusBanner tone="error" density="compact">
                                    无法加载最近操作：{recentError}
                                </StatusBanner>
                            </div>
                        )
                        : recentLogs.length === 0
                        ? (
                            <div className="admin-surface-body p-4 min-w-0">
                                <EmptyState
                                    density="inline"
                                    title="暂无操作记录"
                                />
                            </div>
                        )
                        : (
                            <ul className="admin-activity-list m-0 p-0 list-none">
                                {recentLogs.map((log) => {
                                    const action = describeAuditAction(
                                        log.action,
                                    );
                                    const target = describeAuditTarget(
                                        log.targetType,
                                        log.targetId,
                                        log.metadata,
                                    );
                                    return (
                                        <li
                                            key={log.id}
                                            className="admin-activity-item flex items-center justify-between gap-3 px-4 py-3"
                                        >
                                            <div className="admin-activity-main flex items-center flex-wrap gap-2 min-w-0 flex-1">
                                                <AdminPill
                                                    tone={activityTone(
                                                        log.action,
                                                        action.danger,
                                                    )}
                                                >
                                                    {action.label}
                                                </AdminPill>
                                                <div className="admin-activity-meta inline-flex items-baseline flex-wrap gap-1 min-w-0">
                                                    <span className="admin-activity-actor font-medium text-[var(--foreground)] [overflow-wrap:anywhere]">
                                                        {formatAuditActor(log)
                                                            .label}
                                                    </span>
                                                    <span
                                                        className="admin-activity-arrow text-[var(--muted)]"
                                                        aria-hidden="true"
                                                    >
                                                        →
                                                    </span>
                                                    <span className="admin-activity-target text-[var(--muted)] [overflow-wrap:anywhere]">
                                                        {target.label}
                                                    </span>
                                                </div>
                                            </div>
                                            <time className="admin-activity-time text-[var(--muted)] tabular-nums whitespace-nowrap shrink-0">
                                                {formatAdminTime(
                                                    log.createdAt,
                                                    "recent",
                                                )}
                                            </time>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                </section>

                <section className="admin-surface ui-surface-card admin-policy-card flex flex-col min-w-0">
                    <header className="admin-surface-header flex items-center justify-between gap-3 px-4 py-3 min-w-0">
                        <div className="admin-surface-heading flex flex-col gap-[var(--space-half)] min-w-0">
                            <h3 className="admin-surface-title m-0 font-semibold text-[var(--foreground)]">
                                当前策略
                            </h3>
                        </div>
                        <DrillLink
                            to={routes.admin("settings")}
                            replace
                            label="编辑"
                            accessibleLabel="编辑系统设置"
                        />
                    </header>

                    <dl className="admin-policy-list m-0 p-0">
                        {policyRows.map(({ label, value }) => (
                            <div key={label} className="admin-policy-row flex items-center justify-between gap-3 px-4 py-3">
                                <dt className="admin-policy-label m-0">{label}</dt>
                                <dd className="admin-policy-value m-0 font-medium text-[var(--foreground)] tabular-nums text-end">{value}</dd>
                            </div>
                        ))}
                    </dl>
                </section>
            </div>
        </div>
    );
}
