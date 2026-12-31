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
    Sparkles,
    Users,
} from "lucide-react";
import { ActionGroup } from "../components/searcher/semantic.tsx";
import {
    type AnyRetroPixelIconName,
    ChromeIcon,
} from "../components/ui/retro-pixel-icons.tsx";
import { PageShell } from "../components/searcher/PageShell.tsx";
import { type AdminTab, routes } from "./routes.ts";
import { useAppState } from "./state.tsx";
import "./admin.css";

const ADMIN_NAV_ITEMS: readonly {
    id: AdminTab;
    label: string;
    pixelName: AnyRetroPixelIconName;
    icon: LucideIcon;
}[] = [
    {
        id: "overview",
        label: "概览",
        pixelName: "layout-dashboard",
        icon: LayoutDashboard,
    },
    { id: "users", label: "用户", pixelName: "users", icon: Users },
    { id: "ai", label: "AI", pixelName: "sparkles", icon: Sparkles },
    {
        id: "settings",
        label: "设置",
        pixelName: "sliders",
        icon: SlidersHorizontal,
    },
    { id: "audit", label: "审计", pixelName: "clock", icon: FileClock },
    {
        id: "backup",
        label: "备份",
        pixelName: "hard-drive-download",
        icon: HardDriveDownload,
    },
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
        <header className="admin-panel-header flex flex-wrap items-start justify-between gap-x-4 gap-y-3 mb-5 min-w-0">
            <div className="admin-panel-heading-block flex flex-col gap-1 min-w-0 flex-[1_1_240px]">
                <div className="admin-panel-heading flex items-center flex-wrap gap-2 min-w-0">
                    <h2 className="admin-panel-title m-0 font-semibold text-[var(--foreground)]">{title}</h2>
                    {meta && <span className="admin-panel-meta inline-flex items-center text-[var(--muted)] tabular-nums">{meta}</span>}
                </div>
                {description && (
                    <p className="admin-panel-description m-0">{description}</p>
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
            <ChromeIcon
                name="arrow-left"
                fallback={ArrowLeft}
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
                <aside className="admin-sidebar sticky flex flex-col gap-4 min-w-0">
                    <div className="admin-brand-row flex items-center justify-between gap-3 min-w-0">
                        <div className="admin-brand flex items-center gap-3 min-w-0">
                            <span
                                className="admin-brand-emblem inline-flex items-center justify-center shrink-0 w-[var(--control-compact-height)] h-[var(--control-compact-height)] rounded-[var(--control-radius)]"
                                aria-hidden="true"
                            >
                                <ChromeIcon
                                    name="shield"
                                    fallback={Shield}
                                    size="1em"
                                    className="icon-md"
                                />
                            </span>
                            <div className="admin-brand-text flex flex-col gap-[var(--space-half)] min-w-0">
                                <h1 className="page-title admin-sidebar-title m-0 font-semibold text-[var(--foreground)]">
                                    管理后台
                                </h1>
                                {user && (
                                    <span className="admin-brand-caption text-[var(--muted)] truncate">
                                        @{user.username}
                                    </span>
                                )}
                            </div>
                        </div>
                        <BackHomeLink
                            className="admin-back-link admin-back-link--mobile items-center gap-2 no-underline"
                            iconClassName="icon-sm"
                        />
                    </div>

                    <nav
                        ref={navRef}
                        className="admin-nav sliding-indicator flex flex-col gap-1 min-w-0"
                        data-nav="admin"
                        aria-label="管理后台主导航"
                    >
                        {ADMIN_NAV_ITEMS.map(
                            ({ id, label, pixelName, icon: Icon }) => (
                                <Link
                                    key={id}
                                    to={routes.admin(id)}
                                    replace
                                    className="admin-nav-item ui-nav-item"
                                    aria-current={activeTab === id
                                        ? "page"
                                        : undefined}
                                >
                                    <ChromeIcon
                                        name={pixelName}
                                        fallback={Icon}
                                        size="1em"
                                        className="icon-md admin-nav-icon shrink-0"
                                        aria-hidden="true"
                                    />
                                    <span className="admin-nav-label flex-1 min-w-0">
                                        {label}
                                    </span>
                                </Link>
                            ),
                        )}
                    </nav>

                    <div className="admin-sidebar-footer border-t border-[var(--border-subtle)] pt-3 mt-2">
                        <BackHomeLink
                            className="admin-back-link inline-flex items-center gap-2 no-underline"
                            iconClassName="icon-md"
                        />
                    </div>
                </aside>
                <section className="admin-panel min-w-0 w-full">{children}</section>
            </div>
        </PageShell>
    );
}
