import { type ReactNode, useRef } from "react";
import { useSlidingIndicator } from "../components/ui/use-sliding-indicator.ts";
import { Link } from "react-router-dom";
import {
    ArrowLeft,
    FileClock,
    HardDriveDownload,
    LayoutDashboard,
    type LucideIcon,
    Shield,
    SlidersHorizontal,
    Users,
} from "lucide-react";
import { ActionGroup } from "../components/searcher/semantic.tsx";
import { PageShell } from "../components/searcher/PageShell.tsx";
import { type AdminTab, routes } from "./routes.ts";
import { useAppState } from "./state.tsx";
import "./admin.css";

const ADMIN_NAV_ITEMS: readonly {
    id: AdminTab;
    label: string;
    icon: LucideIcon;
}[] = [
    { id: "overview", label: "概览", icon: LayoutDashboard },
    { id: "users", label: "用户", icon: Users },
    { id: "settings", label: "设置", icon: SlidersHorizontal },
    { id: "audit", label: "审计", icon: FileClock },
    { id: "backup", label: "备份", icon: HardDriveDownload },
];

export interface AdminPanelHeaderProps {
    title: string;
    description?: string;
    meta?: ReactNode;
    actions?: ReactNode;
}

export function AdminPanelHeader({
    title,
    description,
    meta,
    actions,
}: AdminPanelHeaderProps) {
    return (
        <header className="admin-panel-header">
            <div className="admin-panel-heading-block">
                <div className="admin-panel-heading">
                    <h2 className="admin-panel-title">{title}</h2>
                    {meta && <span className="admin-panel-meta">{meta}</span>}
                </div>
                {description && (
                    <p className="admin-panel-description">{description}</p>
                )}
            </div>
            {actions && <ActionGroup>{actions}</ActionGroup>}
        </header>
    );
}

function BackHomeLink({
    className,
    iconClassName,
}: {
    className: string;
    iconClassName: string;
}) {
    return (
        <Link to={routes.home} className={className}>
            <ArrowLeft
                size="1em"
                className={iconClassName}
                aria-hidden="true"
            />
            <span>返回首页</span>
        </Link>
    );
}

export function AdminShell({
    activeTab,
    children,
}: {
    activeTab: AdminTab;
    children: ReactNode;
}) {
    const { user } = useAppState();
    const navRef = useRef<HTMLElement>(null);
    useSlidingIndicator(
        navRef,
        '.admin-nav-item[aria-current="page"]',
        true,
        [activeTab],
    );

    return (
        <PageShell archetype="management">
            <div className="admin-layout admin-shell">
                <aside className="admin-sidebar">
                    <div className="admin-brand-row">
                        <div className="admin-brand">
                            <span
                                className="admin-brand-emblem"
                                aria-hidden="true"
                            >
                                <Shield size="1em" className="icon-md" />
                            </span>
                            <div className="admin-brand-text">
                                <h1 className="page-title admin-sidebar-title">
                                    管理后台
                                </h1>
                                {user && (
                                    <span className="admin-brand-caption">
                                        @{user.username}
                                    </span>
                                )}
                            </div>
                        </div>
                        <BackHomeLink
                            className="admin-back-link admin-back-link--mobile"
                            iconClassName="icon-sm"
                        />
                    </div>

                    <nav
                        ref={navRef}
                        className="admin-nav"
                        data-nav="admin"
                        aria-label="管理后台主导航"
                    >
                        {ADMIN_NAV_ITEMS.map(({ id, label, icon: Icon }) => (
                            <Link
                                key={id}
                                to={routes.admin(id)}
                                replace
                                className="admin-nav-item"
                                aria-current={activeTab === id
                                    ? "page"
                                    : undefined}
                            >
                                <Icon
                                    size="1em"
                                    className="icon-md admin-nav-icon"
                                    aria-hidden="true"
                                />
                                <span className="admin-nav-label">
                                    {label}
                                </span>
                            </Link>
                        ))}
                    </nav>

                    <div className="admin-sidebar-footer">
                        <BackHomeLink
                            className="admin-back-link"
                            iconClassName="icon-md"
                        />
                    </div>
                </aside>
                <section className="admin-panel">{children}</section>
            </div>
        </PageShell>
    );
}
