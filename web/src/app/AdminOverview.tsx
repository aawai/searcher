import { type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
    ChevronRight,
    FileClock,
    HardDriveDownload,
    Layers,
    type LucideIcon,
    Sparkles,
    Users,
} from "lucide-react";
import type { AuditLogDto, ThemeId } from "@shared/contracts.ts";
import { SEARCH_ENGINES } from "@shared/engines.ts";
import { routes } from "./routes.ts";
import { THEME_LABELS } from "../design-system/theme.ts";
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

const POLICY_SHORTCUTS: readonly {
    to: string;
    icon: LucideIcon;
    label: string;
}[] = [
    { to: routes.admin("users"), icon: Users, label: "用户管理" },
    {
        to: routes.admin("backup"),
        icon: HardDriveDownload,
        label: "备份与还原",
    },
];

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
            className="admin-kpi-link"
            aria-label={accessibleLabel}
            render={<Link to={to} replace={replace} />}
        >
            <span>{label}</span>
            <ChevronRight size="1em" className="icon-sm" aria-hidden="true" />
        </Button>
    );
}

function KpiCard({
    icon: Icon,
    iconTone,
    label,
    action,
    children,
}: {
    icon: LucideIcon;
    iconTone: "accent" | "neutral";
    label: string;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <article className="admin-kpi-card">
            <div className="admin-kpi-head">
                <div className="admin-kpi-title-group">
                    <span
                        className="admin-kpi-icon"
                        data-tone={iconTone}
                        aria-hidden="true"
                    >
                        <Icon size="1em" className="icon-sm" />
                    </span>
                    <span className="admin-kpi-label">{label}</span>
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
                    ? <LoadingState>正在加载系统概览…</LoadingState>
                    : (
                        <EmptyState
                            illustration="load-error"
                            title="无法加载系统概览"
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
                    {settings.allowRegistration ? "开放注册" : "仅管理员创建"}
                </AdminPill>
            ),
        },
        { label: "审计保留", value: `${settings.auditRetentionDays} 天` },
        { label: "默认搜索引擎", value: ENGINE_LABELS[settings.defaultEngine] },
        { label: "默认主题", value: THEME_LABELS[settings.defaultTheme] },
        {
            label: "搜索打开方式",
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

            <div className="admin-kpi-grid">
                <KpiCard
                    icon={Users}
                    iconTone="accent"
                    label="注册用户"
                    action={
                        <DrillLink
                            to={routes.admin("users")}
                            replace
                            label="管理"
                            accessibleLabel="管理用户"
                        />
                    }
                >
                    <div className="admin-kpi-value">{overview.totalUsers}</div>
                    <div className="admin-kpi-footer">
                        <div className="admin-kpi-bar" aria-hidden="true">
                            {activeRatio > 0 && (
                                <span
                                    className="admin-kpi-bar-active"
                                    style={{ width: `${activeRatio}%` }}
                                />
                            )}
                            {disabledRatio > 0 && (
                                <span
                                    className="admin-kpi-bar-disabled"
                                    style={{ width: `${disabledRatio}%` }}
                                />
                            )}
                        </div>
                        <div className="admin-kpi-sub">
                            活跃 {overview.activeUsers} · 禁用{" "}
                            {overview.disabledUsers}
                        </div>
                    </div>
                </KpiCard>

                <KpiCard icon={Layers} iconTone="neutral" label="工作区内容">
                    <div className="admin-kpi-dual">
                        <div className="admin-kpi-dual-item">
                            <span className="admin-kpi-dual-value">
                                {overview.totalWebApps}
                            </span>
                            <span className="admin-kpi-dual-label">应用</span>
                        </div>
                        <span
                            className="admin-kpi-dual-divider"
                            aria-hidden="true"
                        />
                        <div className="admin-kpi-dual-item">
                            <span className="admin-kpi-dual-value">
                                {overview.totalDocuments}
                            </span>
                            <span className="admin-kpi-dual-label">笔记</span>
                        </div>
                    </div>
                </KpiCard>

                <KpiCard
                    icon={Sparkles}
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
                    <div className="admin-kpi-value-row">
                        <span className="admin-kpi-value">
                            {overview.totalAiProviders}
                        </span>
                        <span className="admin-kpi-unit">服务商</span>
                    </div>
                    <div className="admin-kpi-sub">
                        已配置 {overview.totalAiModels} 个模型
                    </div>
                </KpiCard>

                <KpiCard
                    icon={FileClock}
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
                    <div className="admin-kpi-value">
                        {overview.totalAuditLogs}
                    </div>
                    <div className="admin-kpi-sub">
                        保留 {settings.auditRetentionDays} 天
                    </div>
                </KpiCard>
            </div>

            <div className="admin-overview-split">
                <section className="admin-surface">
                    <header className="admin-surface-header">
                        <div className="admin-surface-heading">
                            <h3 className="admin-surface-title">
                                最近关键操作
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
                            <div className="admin-surface-body">
                                <StatusBanner tone="error" density="compact">
                                    无法加载最近操作：{recentError}
                                </StatusBanner>
                            </div>
                        )
                        : recentLogs.length === 0
                        ? (
                            <div className="admin-surface-body">
                                <EmptyState
                                    density="inline"
                                    title="暂无操作记录"
                                />
                            </div>
                        )
                        : (
                            <ul className="admin-activity-list">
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
                                            className="admin-activity-item"
                                        >
                                            <div className="admin-activity-main">
                                                <AdminPill
                                                    tone={activityTone(
                                                        log.action,
                                                        action.danger,
                                                    )}
                                                >
                                                    {action.label}
                                                </AdminPill>
                                                <div className="admin-activity-meta">
                                                    <span className="admin-activity-actor">
                                                        {formatAuditActor(log)
                                                            .label}
                                                    </span>
                                                    <span
                                                        className="admin-activity-arrow"
                                                        aria-hidden="true"
                                                    >
                                                        →
                                                    </span>
                                                    <span className="admin-activity-target">
                                                        {target.label}
                                                    </span>
                                                </div>
                                            </div>
                                            <time className="admin-activity-time">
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

                <section className="admin-surface admin-policy-card">
                    <header className="admin-surface-header">
                        <div className="admin-surface-heading">
                            <h3 className="admin-surface-title">
                                当前策略快照
                            </h3>
                        </div>
                        <DrillLink
                            to={routes.admin("settings")}
                            replace
                            label="编辑"
                            accessibleLabel="编辑系统设置"
                        />
                    </header>

                    <dl className="admin-policy-list">
                        {policyRows.map(({ label, value }) => (
                            <div key={label} className="admin-policy-row">
                                <dt className="admin-policy-label">{label}</dt>
                                <dd className="admin-policy-value">{value}</dd>
                            </div>
                        ))}
                    </dl>

                    <footer className="admin-policy-footer">
                        {POLICY_SHORTCUTS.map(({ to, icon: Icon, label }) => (
                            <Link
                                key={to}
                                to={to}
                                replace
                                className="admin-shortcut-link"
                            >
                                <Icon
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>{label}</span>
                                <ChevronRight
                                    size="1em"
                                    className="icon-sm admin-shortcut-chevron"
                                    aria-hidden="true"
                                />
                            </Link>
                        ))}
                    </footer>
                </section>
            </div>
        </div>
    );
}
