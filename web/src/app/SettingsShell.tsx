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
import {
    ChromeIcon,
    type RetroPixelIconName,
} from "../components/ui/retro-pixel-icons.tsx";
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
    {
        label: string;
        icon: LucideIcon;
        pixelIcon: RetroPixelIconName;
        to: string;
    }
> = {
    account: {
        label: "账户",
        icon: UserRound,
        pixelIcon: "user",
        to: routes.account,
    },
    general: {
        label: "通用",
        icon: SlidersHorizontal,
        pixelIcon: "sliders",
        to: routes.settings("general"),
    },
    appearance: {
        label: "外观",
        icon: Palette,
        pixelIcon: "palette",
        to: routes.settings("appearance"),
    },
    ai: {
        label: "AI",
        icon: Sparkles,
        pixelIcon: "sparkles",
        to: routes.settings("ai"),
    },
    data: {
        label: "数据",
        icon: RefreshCw,
        pixelIcon: "refresh",
        to: routes.settings("data"),
    },
    shortcuts: {
        label: "快捷键",
        icon: Keyboard,
        pixelIcon: "keyboard",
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
                    className={`settings-nav sliding-indicator sticky flex flex-col gap-2 min-w-0${
                        host.inWindow && !mobile ? " vibrancy-sidebar" : ""
                    }`}
                    data-nav="settings"
                    data-vibrancy-sidebar={host.inWindow && !mobile
                        ? "thick"
                        : undefined}
                    aria-label="设置分类"
                >
                    <h1 className="settings-nav-title">设置</h1>
                    {user && (
                        <div className="settings-nav-profile-wrap pb-2">
                            <Link
                                to={routes.account}
                                replace={!mobile}
                                className="settings-nav-item ui-nav-item settings-nav-profile"
                                aria-label="账户"
                                aria-current={current === "account"
                                    ? "page"
                                    : undefined}
                            >
                                <span
                                    className="settings-nav-avatar inline-flex flex-none items-center justify-center overflow-hidden rounded-[var(--radius-pill)] text-[var(--foreground)] font-semibold"
                                    aria-hidden="true"
                                >
                                    <UserAvatar user={user} />
                                </span>
                                <span className="settings-nav-profile-copy flex flex-col flex-1 min-w-0">
                                    <span className="settings-nav-profile-name font-semibold text-[var(--foreground)] truncate">
                                        {user.displayName}
                                    </span>
                                    <span className="settings-nav-profile-meta text-[var(--muted)] truncate">
                                        @{user.username}
                                    </span>
                                </span>
                                <ChromeIcon
                                    name="chevron-right"
                                    fallback={ChevronRight}
                                    size="1em"
                                    className="settings-nav-chevron icon-sm"
                                    aria-hidden="true"
                                />
                            </Link>
                        </div>
                    )}
                    <ul className="settings-nav-list flex flex-col gap-[var(--space-half)] m-0 p-0 list-none">
                        {PREFERENCE_SECTIONS.map((id) => {
                            const { icon, pixelIcon, label, to } = sections[id];
                            return (
                                <li key={id}>
                                    <Link
                                        to={to}
                                        replace={!mobile}
                                        className="settings-nav-item ui-nav-item"
                                        aria-current={current === id
                                            ? "page"
                                            : undefined}
                                    >
                                        <ChromeIcon
                                            name={pixelIcon}
                                            fallback={icon}
                                            size="1em"
                                            className="icon-md"
                                            aria-hidden="true"
                                        />
                                        <span className="settings-nav-label flex-1 min-w-0 [overflow-wrap:anywhere]">
                                            {label}
                                        </span>
                                        <ChromeIcon
                                            name="chevron-right"
                                            fallback={ChevronRight}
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
                        <div className="settings-nav-footer mt-auto pt-2">
                            <Link
                                to={routes.admin()}
                                viewTransition
                                className="settings-nav-item ui-nav-item settings-nav-admin"
                            >
                                <ChromeIcon
                                    name="shield"
                                    fallback={Shield}
                                    size="1em"
                                    className="icon-md"
                                    aria-hidden="true"
                                />
                                <span className="settings-nav-label flex-1 min-w-0 [overflow-wrap:anywhere]">
                                    管理后台
                                </span>
                                <ChromeIcon
                                    name="arrow-up-right"
                                    fallback={ArrowUpRight}
                                    size="1em"
                                    className="settings-nav-external shrink-0 text-[var(--muted)] icon-sm"
                                    aria-hidden="true"
                                />
                            </Link>
                        </div>
                    )}
                </nav>
                <section className="settings-panel relative flex flex-col min-w-0 w-full">
                    <div
                        className="settings-panel-header"
                        data-has-actions={actions ? "true" : undefined}
                    >
                        <Link
                            to={routes.settings()}
                            className="settings-back no-underline"
                        >
                            <ChromeIcon
                                name="chevron-left"
                                fallback={ChevronLeft}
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
                    <div
                        ref={panelScrollRef}
                        className="settings-panel-scroll min-w-0"
                    >
                        <div className="settings-content w-full min-w-0">
                            {children}
                        </div>
                    </div>
                </section>
            </div>
        </PageShell>
    );
}
