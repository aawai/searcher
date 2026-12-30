import type { DockEdge } from "@shared/dock.ts";
import { type EngineId, SEARCH_ENGINES } from "@shared/engines.ts";
import { ChevronDown, ChevronRight } from "lucide-react";
import { ChromeIcon } from "../components/ui/retro-pixel-icons.tsx";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../components/searcher/semantic.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../components/ui/select.tsx";
import { Switch } from "../components/ui/switch.tsx";
import { type WallpaperHistoryRecord } from "../components/wallpaper/wallpaper-choices.ts";
export type { WallpaperHistoryRecord };
import { MEDIA_QUERIES } from "../design-system/breakpoints.ts";
import {
    DOCK_EDGE_OPTIONS,
    DOCK_SYSTEM_ITEMS,
} from "../features/dock/DockOrderList.tsx";
import { useDock } from "../features/dock/DockProvider.tsx";
import { DataPortabilitySection } from "../features/portability/DataPortabilitySection.tsx";
import { BookmarkletSection } from "../features/share/BookmarkletSection.tsx";
import { ShortcutsSettings } from "../features/shortcuts/ShortcutsSettings.tsx";
import { ApiError } from "../lib/api.ts";
import { AiSettings } from "./AiSettings.tsx";
import { AppearanceSettingsTab } from "./AppearanceSettingsTab.tsx";
import {
    describeHomeMasthead,
    HOME_MASTHEAD_PRESET_CHOICES,
    type HomeMastheadPreset,
    homeMastheadPresetPatch,
    resolveHomeMastheadMode,
} from "./home-masthead-presets.ts";
import { NotFoundContent } from "./NotFoundPage.tsx";
import { type PageHost, usePagePresenter } from "./page-host.tsx";
import { routes, type SettingsTab, settingsTab } from "./routes.ts";
import { SettingsShell } from "./SettingsShell.tsx";
import { type Appearance, useAppState } from "./state.tsx";
import "./settings.css";

function Choices<T extends string>({
    title,
    description,
    value,
    values,
    control,
    select,
}: {
    title: string;
    description?: ReactNode;
    value: string;
    values: readonly (readonly [T, string])[];
    control: "select" | "segmented";
    select: (v: T) => void;
}) {
    const input = control === "select"
        ? (
            <div className="settings-choice-select flex justify-end max-w-full">
                <Select
                    items={values.map(([id, label]) => ({ value: id, label }))}
                    value={value as T}
                    onValueChange={(next) => {
                        if (next !== null) select(next as T);
                    }}
                >
                    <SelectTrigger aria-label={title}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="end">
                        {values.map(([id, label]) => (
                            <SelectItem key={id} value={id}>
                                {label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
        )
        : (
            <RadioGroup
                variant="segmented"
                value={value}
                onValueChange={(next) => select(next as T)}
                aria-label={title}
            >
                {values.map(([id, label]) => (
                    <RadioGroupItem key={id} value={id}>
                        {label}
                    </RadioGroupItem>
                ))}
            </RadioGroup>
        );
    return (
        <SettingsRow title={title} description={description}>
            {input}
        </SettingsRow>
    );
}

function SwitchRow({
    title,
    description,
    checked,
    onCheckedChange,
    ariaLabel,
    testId,
}: {
    title: string;
    description?: ReactNode;
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    ariaLabel?: string;
    testId?: string;
}) {
    return (
        <SettingsRow title={title} description={description}>
            <Switch
                checked={checked}
                onCheckedChange={onCheckedChange}
                aria-label={ariaLabel ?? title}
                data-testid={testId}
            />
        </SettingsRow>
    );
}

function NavSettingsRow({
    title,
    description,
    badge,
    to,
    Link,
}: {
    title: string;
    description?: string;
    badge?: string;
    to: string;
    Link: PageHost["Link"];
}) {
    return (
        <SettingsRow
            title={badge
                ? (
                    <span className="settings-row-title-inline inline-flex items-center gap-1.5">
                        <span>{title}</span>
                        <Badge variant="secondary">{badge}</Badge>
                    </span>
                )
                : title}
            description={description}
        >
            <Button
                variant="ghost"
                size="sm"
                aria-label={`打开${title}`}
                render={<Link to={to} viewTransition />}
            >
                打开
                <ChromeIcon
                    name="chevron-right"
                    fallback={ChevronRight}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
            </Button>
        </SettingsRow>
    );
}

function toastErrorMessage(error: unknown, fallback: string): string {
    if (error instanceof ApiError) return error.message;
    if (error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)) {
        return error.message;
    }
    return fallback;
}

export interface SettingsPanelProps {
    host: PageHost;
    tab?: SettingsTab;
}

export function SettingsPage() {
    return <SettingsContent host={usePagePresenter()} />;
}

export function SettingsContent({ host }: { host: PageHost }) {
    const tab = settingsTab(host.location.pathname);
    if (!tab) {
        return (
            <NotFoundContent
                parent={{ label: "设置", to: routes.settings() }}
                location={host.location}
                Link={host.Link}
            />
        );
    }
    return (
        <SettingsShell current={tab} host={host}>
            <SettingsPanel host={host} tab={tab} />
        </SettingsShell>
    );
}

export function SettingsPanel({ host, tab: tabProp }: SettingsPanelProps) {
    const { location, Link } = host;
    const {
        appearance,
        setAppearance,
        user,
        authSession,
    } = useAppState();
    const isAdmin = user?.role === "admin";
    const dock = useDock();
    const [isMobileViewport, setIsMobileViewport] = useState(() =>
        typeof globalThis.matchMedia !== "undefined"
            ? globalThis.matchMedia(MEDIA_QUERIES.belowMedium).matches
            : false
    );
    useEffect(() => {
        if (typeof globalThis.matchMedia === "undefined") return;
        const media = globalThis.matchMedia(MEDIA_QUERIES.belowMedium);
        const change = () => setIsMobileViewport(media.matches);
        media.addEventListener("change", change);
        return () => media.removeEventListener("change", change);
    }, []);
    const [dockSystemEntriesOpen, setDockSystemEntriesOpen] = useState(false);
    const dockSectionRef = useRef<HTMLElement | null>(null);
    const focusDockSettings = (
        location.state as { focusDockSettings?: number } | null
    )?.focusDockSettings;
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const [mastheadDetailsOpen, setMastheadDetailsOpen] = useState(false);
    const [toast, setToast] = useState<
        { message: string; tone: "success" | "error" } | null
    >(null);
    const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
        undefined,
    );
    const tab = tabProp ?? settingsTab(location.pathname);

    const isStillActive = () => mounted.current && authSession.isCurrent();

    const showToast = (
        message: string,
        tone: "success" | "error" = "success",
    ) => {
        if (!isStillActive()) return;
        clearTimeout(toastTimerRef.current);
        setToast({ message, tone });
        toastTimerRef.current = setTimeout(() => {
            setToast(null);
            toastTimerRef.current = undefined;
        }, tone === "error" ? 4500 : 3000);
    };

    useEffect(() => {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = undefined;
        setToast(null);
    }, [tab]);

    useEffect(() => () => clearTimeout(toastTimerRef.current), []);

    function patchAppearance(patch: Partial<Appearance>) {
        void setAppearance(patch).catch((error: unknown) => {
            showToast(
                toastErrorMessage(error, "保存设置失败，请重试"),
                "error",
            );
        });
    }

    function set<K extends keyof Appearance>(key: K, value: Appearance[K]) {
        patchAppearance({ [key]: value });
    }

    useEffect(() => {
        if (tab !== "general" || !host.active || !user || !focusDockSettings) {
            return;
        }
        setDockSystemEntriesOpen(true);
        const frame = requestAnimationFrame(() => {
            const reducedMotion =
                typeof globalThis.matchMedia !== "undefined" &&
                globalThis.matchMedia("(prefers-reduced-motion: reduce)")
                    .matches;
            dockSectionRef.current?.scrollIntoView({
                behavior: reducedMotion ? "auto" : "smooth",
                block: "start",
            });
        });
        return () => cancelAnimationFrame(frame);
    }, [tab, host.active, user, focusDockSettings]);

    if (!tab) {
        return (
            <NotFoundContent
                parent={{ label: "设置", to: routes.settings() }}
                location={host.location}
                Link={host.Link}
            />
        );
    }

    const mastheadMode = resolveHomeMastheadMode(appearance, Boolean(user));
    const mastheadDescription = describeHomeMasthead(appearance, Boolean(user));

    return (
        <>
            {tab === "general" && (
                <>
                    <SettingsGroup title="搜索">
                        <Choices
                            title="搜索引擎"
                            value={appearance.engine}
                            control="select"
                            values={SEARCH_ENGINES.map((e) =>
                                [e.id, e.label] as const
                            )}
                            select={(v) => set("engine", v as EngineId)}
                        />
                        <Choices
                            title="打开方式"
                            value={appearance.target}
                            control="segmented"
                            values={[
                                ["current", "当前标签页"],
                                ["new_tab", "新标签页"],
                            ] as const}
                            select={(v) => set("target", v)}
                        />
                    </SettingsGroup>
                    <SettingsGroup title="首页显示">
                        {user && (
                            <SwitchRow
                                title="显示应用名称"
                                checked={appearance.showAppLabels}
                                onCheckedChange={(v) => set("showAppLabels", v)}
                            />
                        )}
                        <SettingsRow
                            title="首页刊头"
                            description={mastheadMode === "custom"
                                ? `自定义：${mastheadDescription}`
                                : mastheadDescription}
                        >
                            <RadioGroup
                                variant="segmented"
                                value={mastheadMode === "custom"
                                    ? ""
                                    : mastheadMode}
                                onValueChange={(next) =>
                                    patchAppearance(
                                        homeMastheadPresetPatch(
                                            next as HomeMastheadPreset,
                                            Boolean(user),
                                        ),
                                    )}
                                aria-label="首页刊头"
                                data-testid="home-masthead-preset-group"
                            >
                                {HOME_MASTHEAD_PRESET_CHOICES.map((
                                    [id, label],
                                ) => (
                                    <RadioGroupItem
                                        key={id}
                                        value={id}
                                        data-testid={`home-masthead-preset-${id}`}
                                    >
                                        {label}
                                    </RadioGroupItem>
                                ))}
                            </RadioGroup>
                        </SettingsRow>
                        <SettingsRow title="刊头细调">
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-expanded={mastheadDetailsOpen}
                                aria-controls="home-masthead-custom-options"
                                onClick={() =>
                                    setMastheadDetailsOpen((open) => !open)}
                                data-testid="home-masthead-details-toggle"
                            >
                                <span>
                                    {mastheadDetailsOpen ? "收起" : "细调"}
                                </span>
                                <ChromeIcon
                                    name="chevron-down"
                                    fallback={ChevronDown}
                                    size="1em"
                                    className="icon-sm settings-disclosure-chevron"
                                    data-expanded={mastheadDetailsOpen ||
                                        undefined}
                                    aria-hidden="true"
                                />
                            </Button>
                        </SettingsRow>
                        {mastheadDetailsOpen && (
                            <div
                                id="home-masthead-custom-options"
                                className="settings-disclosure-rows"
                            >
                                <SwitchRow
                                    title="显示日期"
                                    checked={appearance.showHomeDate}
                                    onCheckedChange={(v) =>
                                        set("showHomeDate", v)}
                                />
                                <SwitchRow
                                    title="显示时间"
                                    checked={appearance.showHomeTime}
                                    onCheckedChange={(v) =>
                                        set("showHomeTime", v)}
                                />
                                {user && (
                                    <SwitchRow
                                        title="继续上次内容"
                                        description="上次的文档或 AI 对话"
                                        checked={appearance.showHomeContinue}
                                        onCheckedChange={(v) =>
                                            set("showHomeContinue", v)}
                                    />
                                )}
                                <SwitchRow
                                    title="小屏默认收起"
                                    checked={appearance.homeMastheadCollapsed}
                                    onCheckedChange={(v) =>
                                        set("homeMastheadCollapsed", v)}
                                />
                            </div>
                        )}
                    </SettingsGroup>
                    {user && (
                        <SettingsGroup
                            ref={dockSectionRef}
                            id="settings-dock"
                            data-dock-settings
                            title="任务栏"
                        >
                            {!isMobileViewport && (
                                <>
                                    <SettingsRow title="位置">
                                        <RadioGroup
                                            variant="segmented"
                                            value={dock.layout.edge}
                                            onValueChange={(value) =>
                                                dock.setLayout({
                                                    edge: value as DockEdge,
                                                })}
                                            aria-label="任务栏位置"
                                        >
                                            {DOCK_EDGE_OPTIONS.map((
                                                { edge, label },
                                            ) => (
                                                <RadioGroupItem
                                                    key={edge}
                                                    value={edge}
                                                    data-dock-edge={edge}
                                                >
                                                    {label}
                                                </RadioGroupItem>
                                            ))}
                                        </RadioGroup>
                                    </SettingsRow>
                                    <SettingsRow title="自动隐藏">
                                        <Switch
                                            checked={dock.layout.autoHide}
                                            onCheckedChange={(autoHide) =>
                                                dock.setLayout({
                                                    autoHide,
                                                })}
                                            aria-label="自动隐藏任务栏"
                                            data-dock-auto-hide-toggle
                                            data-testid="dock-auto-hide-toggle"
                                        />
                                    </SettingsRow>
                                </>
                            )}
                            <SwitchRow
                                title="收起为悬浮球"
                                checked={dock.layout.collapsed}
                                onCheckedChange={(collapsed) =>
                                    dock.setLayout({ collapsed })}
                                testId="dock-collapse-toggle"
                            />
                            <SettingsRow title="系统入口">
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    aria-expanded={dockSystemEntriesOpen}
                                    aria-controls="settings-dock-system-entries"
                                    onClick={() =>
                                        setDockSystemEntriesOpen((open) =>
                                            !open
                                        )}
                                    data-testid="dock-system-entries-toggle"
                                >
                                    <span>
                                        {dockSystemEntriesOpen
                                            ? "收起"
                                            : "展开"}
                                    </span>
                                    <ChromeIcon
                                        name="chevron-down"
                                        fallback={ChevronDown}
                                        size="1em"
                                        className="icon-sm settings-disclosure-chevron"
                                        data-expanded={dockSystemEntriesOpen ||
                                            undefined}
                                        aria-hidden="true"
                                    />
                                </Button>
                            </SettingsRow>
                            {dockSystemEntriesOpen && (
                                <div
                                    id="settings-dock-system-entries"
                                    className="settings-disclosure-rows"
                                >
                                    {dock.preferences.systemOrder.map(
                                        (id) => {
                                            const { label, icon: Icon } =
                                                DOCK_SYSTEM_ITEMS[id];
                                            return (
                                                <SettingsRow
                                                    key={id}
                                                    title={
                                                        <span className="settings-dock-system-label inline-flex items-center gap-3 [&_svg]:text-[var(--muted)]">
                                                            <Icon
                                                                size="1em"
                                                                className="icon-md"
                                                                aria-hidden="true"
                                                            />
                                                            {label}
                                                        </span>
                                                    }
                                                >
                                                    <Switch
                                                        checked={!dock
                                                            .preferences
                                                            .hiddenSystemIds
                                                            .includes(id)}
                                                        onCheckedChange={(
                                                            visible,
                                                        ) => void dock
                                                            .setSystemVisible(
                                                                id,
                                                                visible,
                                                            )}
                                                        aria-label={`显示 ${label}`}
                                                        data-dock-system-toggle={id}
                                                    />
                                                </SettingsRow>
                                            );
                                        },
                                    )}
                                </div>
                            )}
                        </SettingsGroup>
                    )}
                </>
            )}
            {tab === "appearance" && (
                <AppearanceSettingsTab onNotify={showToast} />
            )}
            {tab === "ai" && <AiSettings key={authSession.generation} host={host} />}
            {tab === "data" && (
                <>
                    <div
                        className="settings-sync-strip flex items-start gap-2.5 px-[var(--space-card-padding)] py-3 mb-5 rounded-[var(--radius)]"
                        data-settings-status={user ? "synced" : "guest"}
                        data-synced={Boolean(user) || undefined}
                    >
                        <span
                            className="settings-sync-strip__dot w-2 h-2 mt-1.5 rounded-[var(--radius-pill)] shrink-0"
                            aria-hidden="true"
                        />
                        <div className="settings-sync-strip__copy flex flex-col gap-[var(--space-half)] min-w-0">
                            <div className="settings-sync-strip__title font-medium text-[var(--foreground)]">
                                {user
                                    ? `已开启云端同步 · ${user.displayName}`
                                    : "本地访客模式"}
                            </div>
                            <div className="settings-sync-strip__desc text-[var(--muted)]">
                                {user
                                    ? "数据跨设备同步，任务栏位置仅存本机。"
                                    : "仅存本机，登录后可跨设备同步。"}
                            </div>
                        </div>
                    </div>
                    {user && (
                        <DataPortabilitySection
                            key={authSession.generation}
                            active={host.active}
                            onNotify={showToast}
                        >
                            <NavSettingsRow
                                title="回收站"
                                to={routes.trash}
                                Link={Link}
                            />
                            {isAdmin && (
                                <>
                                    <NavSettingsRow
                                        title="系统备份与还原"
                                        badge="管理员"
                                        to={routes.admin("backup")}
                                        Link={Link}
                                    />
                                    <NavSettingsRow
                                        title="设计实验室"
                                        badge="管理员"
                                        to={routes.designLab}
                                        Link={Link}
                                    />
                                </>
                            )}
                        </DataPortabilitySection>
                    )}
                    <BookmarkletSection />
                </>
            )}
            {tab === "shortcuts" && <ShortcutsSettings />}
            <StatusBanner
                tone={toast?.tone ?? "success"}
                presentation="floating"
                className="settings-toast"
                open={host.active && toast !== null}
                data-testid="wallpaper-toast"
            >
                {toast?.message}
            </StatusBanner>
        </>
    );
}
