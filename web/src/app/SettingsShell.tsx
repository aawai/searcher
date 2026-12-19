import {
    ArrowUpRight,
    ChevronLeft,
    ChevronRight,
    Keyboard,
    type LucideIcon,
    Palette,
    RefreshCw,
    Shield,
    SlidersHorizontal,
    Sparkles,
    UserRound,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useSlidingIndicator } from "../components/ui/use-sliding-indicator.ts";
import { PageHeader } from "../components/searcher/PageHeader.tsx";
import { PageShell } from "../components/searcher/PageShell.tsx";
import { UserAvatar } from "../components/searcher/UserAvatar.tsx";
import { routes, type SettingsTab } from "./routes.ts";
import { useAppState } from "./state.tsx";
import type { PageHost } from "./page-host.tsx";
import "./settings.css";

export type SettingsSection = SettingsTab | "account";

/** Navigation order. The account entry is rendered in the sidebar profile header for signed-in users. */
const sections: Record<
    SettingsSection,
    { label: string; icon: LucideIcon; to: string }
> = {
    account: { label: "账户", icon: UserRound, to: routes.account },
    general: {
        label: "通用",
        icon: SlidersHorizontal,
        to: routes.settings("general"),
    },
    appearance: {
        label: "外观",
        icon: Palette,
        to: routes.settings("appearance"),
    },
    ai: { label: "AI", icon: Sparkles, to: routes.settings("ai") },
    data: { label: "数据", icon: RefreshCw, to: routes.settings("data") },
    shortcuts: {
        label: "快捷键",
        icon: Keyboard,
        to: routes.settings("shortcuts"),
    },
};

const PREFERENCE_SECTIONS: readonly SettingsTab[] = [
    "general",
    "appearance",
    "ai",
    "data",
    "shortcuts",
];

/**
 * Settings archetype shared by the preference tabs and the account page: a
 * full-height split sidebar beside an independently scrolled panel on wide
 * screens; on narrow screens `/settings` is the list and every section opens
 * as a detail view with a compact inline back bar.
 */
export function SettingsShell(
    { current, actions, children, host }: {
        current: SettingsSection;
        actions?: ReactNode;
        children: ReactNode;
        host: PageHost;
    },
) {
    const { user } = useAppState();
    const { location, narrow: mobile, Link } = host;
    const layoutRef = useRef<HTMLDivElement>(null);
    const panelScrollRef = useRef<HTMLDivElement>(null);
    const navRef = useRef<HTMLElement>(null);
    useSlidingIndicator(
        navRef,
        '.settings-nav-item[aria-current="page"]',
        !mobile,
        [current, mobile, Boolean(user)],
    );

    useLayoutEffect(() => {
        if (panelScrollRef.current) {
            panelScrollRef.current.scrollTop = 0;
        }
        if (host.inWindow) {
            const scrollContainer = layoutRef.current?.closest<HTMLElement>(
                ".window-frame__content",
            );
            if (scrollContainer) {
                scrollContainer.scrollTop = 0;
                return;
            }
        }
        globalThis.scrollTo?.(0, 0);
    }, [location.pathname, current, host.inWindow]);

    return (
        <PageShell as={host.inWindow ? "section" : "main"} archetype="utility">
            <div
                ref={layoutRef}
                className="settings-layout"
                data-host-narrow={mobile ? "true" : undefined}
                data-host-window={host.inWindow ? "true" : undefined}
                data-view={location.pathname === routes.settings()
                    ? "list"
                    : "detail"}
            >
                <nav
                    ref={navRef}
                    className="settings-nav"
                    data-nav="settings"
                    aria-label="设置分类"
                >
                    <h1 className="settings-nav-title">设置</h1>
                    {user && (
                        <div className="settings-nav-profile-wrap">
                            <Link
                                to={routes.account}
                                replace={!mobile}
                                className="settings-nav-item settings-nav-profile"
                                aria-label="账户"
                                aria-current={current === "account"
                                    ? "page"
                                    : undefined}
                            >
                                <span
                                    className="settings-nav-avatar"
                                    aria-hidden="true"
                                >
                                    <UserAvatar user={user} />
                                </span>
                                <span className="settings-nav-profile-copy">
                                    <span className="settings-nav-profile-name">
                                        {user.displayName}
                                    </span>
                                    <span className="settings-nav-profile-meta">
                                        @{user.username}
                                    </span>
                                </span>
                                <ChevronRight
                                    size="1em"
                                    className="settings-nav-chevron icon-sm"
                                    aria-hidden="true"
                                />
                            </Link>
                        </div>
                    )}
                    <ul className="settings-nav-list">
                        {PREFERENCE_SECTIONS.map((id) => {
                            const { icon: Icon, label, to } = sections[id];
                            return (
                                <li key={id}>
                                    <Link
                                        to={to}
                                        replace={!mobile}
                                        className="settings-nav-item"
                                        aria-current={current === id
                                            ? "page"
                                            : undefined}
                                    >
                                        <Icon
                                            size="1em"
                                            className="icon-md"
                                            aria-hidden="true"
                                        />
                                        <span className="settings-nav-label">
                                            {label}
                                        </span>
                                        <ChevronRight
                                            size="1em"
                                            className="settings-nav-chevron icon-sm"
                                            aria-hidden="true"
                                        />
                                    </Link>
                                </li>
                            );
                        })}
                    </ul>
                    {user?.role === "admin" && (
                        <div className="settings-nav-footer">
                            <Link
                                to={routes.admin()}
                                viewTransition
                                className="settings-nav-item settings-nav-admin"
                            >
                                <Shield
                                    size="1em"
                                    className="icon-md"
                                    aria-hidden="true"
                                />
                                <span className="settings-nav-label">
                                    管理后台
                                </span>
                                <ArrowUpRight
                                    size="1em"
                                    className="settings-nav-external icon-sm"
                                    aria-hidden="true"
                                />
                            </Link>
                        </div>
                    )}
                </nav>
                <section className="settings-panel">
                    <div
                        className="settings-panel-header"
                        data-has-actions={actions ? "true" : undefined}
                    >
                        <Link to={routes.settings()} className="settings-back">
                            <ChevronLeft
                                size="1em"
                                className="icon-md"
                                aria-hidden="true"
                            />
                            <span>设置</span>
                        </Link>
                        <PageHeader
                            title={sections[current].label}
                            actions={actions}
                        />
                    </div>
                    <div ref={panelScrollRef} className="settings-panel-scroll">
                        <div className="settings-content">{children}</div>
                    </div>
                </section>
            </div>
        </PageShell>
    );
}
